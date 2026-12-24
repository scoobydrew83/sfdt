// V02: the bash twins (scripts/lib/metadata-parser.sh, scripts/lib/git-utils.sh)
// are folded into the JS engine. These tests run the bash function and the JS
// function on the same input and compare the answers, so the bash sources can
// be deleted later without a behaviour change nobody saw.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import path from 'path';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';
import fs from 'fs-extra';
import { createGitRepo, gitEnv, writeApexClass } from '../helpers/git-repo.js';
import { getMetadataType, getMemberName, parseNameStatus } from '../../src/lib/metadata-mapper.js';
import * as gitUtils from '../../src/lib/git-utils.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PARSER_SH = path.join(ROOT, 'scripts', 'lib', 'metadata-parser.sh');
const GIT_UTILS_SH = path.join(ROOT, 'scripts', 'lib', 'git-utils.sh');

function bash(lib, script, { cwd, args = [] } = {}) {
  return execFileSync('bash', ['-c', `source "$0"; ${script}`, lib, ...args], {
    cwd,
    env: gitEnv(),
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** `status` of a bash predicate: 0 → true. */
function bashOk(lib, script, opts) {
  try {
    bash(lib, script, opts);
    return true;
  } catch {
    return false;
  }
}

describe('bash mapper twin (scripts/lib/metadata-parser.sh)', () => {
  const base = 'force-app/main/default';

  // Paths in the layout Salesforce writes them. The bash mapper types every
  // one of these; the registry-backed mapper must give the same answer.
  const SAME = [
    `${base}/classes/AccountService.cls`,
    `${base}/classes/AccountService.cls-meta.xml`,
    `${base}/triggers/AccountTrigger.trigger`,
    `${base}/triggers/AccountTrigger.trigger-meta.xml`,
    `${base}/flows/Onboarding.flow-meta.xml`,
    `${base}/objects/Invoice__c/Invoice__c.object-meta.xml`,
    `${base}/objects/Invoice__c/fields/Total__c.field-meta.xml`,
    `${base}/permissionsets/Billing.permissionset-meta.xml`,
    `${base}/layouts/Invoice__c-Invoice Layout.layout-meta.xml`,
    `${base}/pages/Checkout.page-meta.xml`,
    `${base}/components/Banner.component-meta.xml`,
    `${base}/applications/Billing.app-meta.xml`,
    `${base}/tabs/Invoice__c.tab-meta.xml`,
    `${base}/labels/CustomLabels.labels-meta.xml`,
    `${base}/customMetadata/Setting.Default.md-meta.xml`,
    `${base}/externalServiceRegistrations/Erp.externalServiceRegistration-meta.xml`,
    `${base}/lwc/invoiceCard/invoiceCard.js`,
    `${base}/lwc/invoiceCard/invoiceCard.html`,
    `${base}/lwc/invoiceCard/invoiceCard.js-meta.xml`,
    `${base}/lwc/invoiceCard/__tests__/invoiceCard.test.js`,
    `${base}/aura/legacyPanel/legacyPanel.cmp`,
    `${base}/aura/legacyPanel/legacyPanelController.js`,
    `${base}/aiAuthoringBundles/Concierge/Concierge.agent`,
    `${base}/aiAuthoringBundles/Concierge/Concierge.bundle-meta.xml`,
    `${base}/bots/Concierge/Concierge.bot-meta.xml`,
    `${base}/bots/Concierge/v1.botVersion-meta.xml`,
    `${base}/genAiPlanners/Planner.genAiPlanner-meta.xml`,
    `${base}/genAiPlannerBundles/Planner/Planner.genAiPlannerBundle-meta.xml`,
    `${base}/genAiPlugins/Topic.genAiPlugin-meta.xml`,
    `${base}/genAiFunctions/Lookup/Lookup.genAiFunction-meta.xml`,
    `${base}/genAiPromptTemplates/Summary.genAiPromptTemplate-meta.xml`,
    `${base}/aiEvaluationDefinitions/Check.aiEvaluationDefinition-meta.xml`,
  ];

  // Where the registry is right and the bash mapper is not. Each line is a
  // difference a release manifest shows after the switch.
  const BETTER = [
    // [path, bash type, bash member, registry type, registry member]
    [`${base}/email/Support/Welcome.email-meta.xml`, 'EmailTemplate', 'Welcome', 'EmailTemplate', 'Support/Welcome'],
    [`${base}/objects/Account/validationRules/NeedsOwner.validationRule-meta.xml`, 'UNKNOWN', null, 'ValidationRule', 'Account.NeedsOwner'],
    [`${base}/objects/Account/recordTypes/Partner.recordType-meta.xml`, 'UNKNOWN', null, 'RecordType', 'Account.Partner'],
    [`${base}/objects/Account/compactLayouts/Summary.compactLayout-meta.xml`, 'UNKNOWN', null, 'CompactLayout', 'Account.Summary'],
    [`${base}/objects/Account/listViews/All.listView-meta.xml`, 'UNKNOWN', null, 'ListView', 'Account.All'],
    [`${base}/flexipages/Home.flexipage-meta.xml`, 'UNKNOWN', null, 'FlexiPage', 'Home'],
    [`${base}/staticresources/lib.resource-meta.xml`, 'UNKNOWN', null, 'StaticResource', 'lib'],
    [`${base}/profiles/Admin.profile-meta.xml`, 'UNKNOWN', null, 'Profile', 'Admin'],
  ];

  function bashMap(files) {
    const out = bash(
      PARSER_SH,
      'for f in "$@"; do t=$(get_metadata_type "$f"); m=""; if [ "$t" != SKIP ] && [ "$t" != UNKNOWN ]; then m=$(get_member_name "$f" "$t"); fi; printf "%s\\t%s\\t%s\\n" "$f" "$t" "$m"; done',
      { args: files },
    );
    return out
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [file, type, member] = line.split('\t');
        return { file, type, member: member || null };
      });
  }

  it('V02: the JS mapper gives the bash mapper\'s type and member for every path the bash mapper types', () => {
    const rows = bashMap(SAME);
    expect(rows).toHaveLength(SAME.length);
    for (const { file, type, member } of rows) {
      expect(type, `bash types ${file}`).not.toBe('UNKNOWN');
      expect(getMetadataType(file), file).toBe(type);
      if (type !== 'SKIP') expect(getMemberName(file, type), file).toBe(member);
    }
  });

  it('V02: where the two differ, the registry answer is the one package.xml needs', () => {
    const rows = bashMap(BETTER.map((r) => r[0]));
    rows.forEach((row, i) => {
      const [file, bashType, bashMember, type, member] = BETTER[i];
      expect(row.type, `bash: ${file}`).toBe(bashType);
      if (bashMember) expect(row.member, `bash: ${file}`).toBe(bashMember);
      expect(getMetadataType(file), file).toBe(type);
      expect(getMemberName(file, type), file).toBe(member);
    });
  });
});

describe('bash git helper twin (scripts/lib/git-utils.sh)', () => {
  let repo;
  let divergence;

  beforeAll(async () => {
    repo = await createGitRepo('sfdt-v02-');
    await writeApexClass(repo, 'force-app/main/default', 'Alpha');
    repo.commit('first');
    repo.git('tag', '-a', 'v0.9.0', '-m', 'Release 0.9.0');
    await writeApexClass(repo, 'force-app/main/default', 'Beta');
    divergence = repo.commit('second');
    repo.git('tag', '-a', 'v0.10.0', '-m', 'Release 0.10.0');
    repo.git('tag', 'not-a-release');
    repo.git('checkout', '-q', '-b', 'feature/twins');
    await writeApexClass(repo, 'force-app/main/default', 'Gamma');
    await repo.remove('force-app/main/default/classes/Alpha.cls');
    await repo.remove('force-app/main/default/classes/Alpha.cls-meta.xml');
    repo.commit('third');
  });

  afterAll(async () => {
    await repo?.cleanup();
  });

  const sh = (script) => bash(GIT_UTILS_SH, script, { cwd: repo.root }).trim();

  it('V02: getLatestReleaseTag sorts by version like get_latest_release_tag', async () => {
    expect(sh('get_latest_release_tag')).toBe('v0.10.0');
    expect(await gitUtils.getLatestReleaseTag(repo.root)).toBe('v0.10.0');
  });

  it('V02: tagExists agrees with tag_exists', async () => {
    for (const tag of ['v0.9.0', 'v0.10.0', 'v9.9.9', 'not-a-release']) {
      const expected = bashOk(GIT_UTILS_SH, `tag_exists ${tag}`, { cwd: repo.root });
      expect(await gitUtils.tagExists(tag, repo.root), tag).toBe(expected);
    }
  });

  it('V02: getCurrentBranch agrees with get_current_branch', async () => {
    expect(sh('get_current_branch')).toBe('feature/twins');
    expect(await gitUtils.getCurrentBranch(repo.root)).toBe('feature/twins');
  });

  it('V02: getBranchDivergencePoint agrees with get_branch_divergence_point', async () => {
    expect(sh('get_branch_divergence_point main')).toBe(divergence);
    expect(await gitUtils.getBranchDivergencePoint('main', repo.root)).toBe(divergence);
  });

  it('V02: diffNameStatus returns the lines get_changed_files returns', async () => {
    const expected = sh('get_changed_files v0.9.0 HEAD force-app/');
    const actual = await gitUtils.diffNameStatus('v0.9.0', 'HEAD', ['force-app/'], repo.root);
    expect(actual.exitCode).toBe(0);
    // The same changes, in a different dress: the script prints lines, the JS
    // helper asks git for NUL-separated fields so that no path is ever quoted.
    expect(actual.stdout).toContain('\0');
    expect(parseNameStatus(actual.stdout)).toEqual(parseNameStatus(expected));
    expect(expected).toContain('D\tforce-app/main/default/classes/Alpha.cls');
  });

  it('V02: isGitClean agrees with is_git_clean, clean and dirty', async () => {
    expect(bashOk(GIT_UTILS_SH, 'is_git_clean', { cwd: repo.root })).toBe(true);
    expect(await gitUtils.isGitClean(repo.root)).toBe(true);
    await fs.appendFile(path.join(repo.root, 'force-app/main/default/classes/Beta.cls'), '// edit\n');
    try {
      expect(bashOk(GIT_UTILS_SH, 'is_git_clean', { cwd: repo.root })).toBe(false);
      expect(await gitUtils.isGitClean(repo.root)).toBe(false);
    } finally {
      repo.git('checkout', '--', 'force-app/main/default/classes/Beta.cls');
    }
  });

  it('V02: the four ops scripts no longer source the git helper library they never call', async () => {
    for (const name of ['preflight', 'smoke', 'rollback', 'drift']) {
      const file = path.join(ROOT, 'scripts', 'ops', `${name}.sh`);
      const text = await fs.readFile(file, 'utf-8');
      expect(text, name).not.toMatch(/git-utils\.sh/);
      // Still its own strict mode, and still parses.
      expect(text, name).toMatch(/^set -euo pipefail$/m);
      execFileSync('bash', ['-n', file]);
    }
  });
});
