import chalk from 'chalk';
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';
import { glob } from 'glob';
import { resolveExitCode } from '../lib/exit-codes.js';
import { emitJson, emitJsonError } from '../lib/output.js';
import {
  AGENTS_TARGET,
  DEPRECATED_TARGET_ALIASES,
  exportAgentsLayout,
  exportClaudeLayout,
  isEvalFile,
  resolveExportTarget,
} from '../lib/skills-export.js';
import { assertNoLinkOut } from '../lib/safe-path.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// GUARD(test: test/commands/skills.test.js::finds the bundled skills when the CWD is outside the package): CWD-based skills path breaks installed packages
const SKILLS_DIR = path.resolve(__dirname, '..', '..', 'skills');

/** One frontmatter value without its quotes; a double-quoted one also has its escapes (\") decoded. */
function parseScalar(text) {
  if (/^".*"$/.test(text)) {
    try {
      return JSON.parse(text);
    } catch {
      // GUARD(test: test/commands/skills.test.js::exports a description holding a YAML escape that JSON does not have): YAML escapes that JSON lacks must not crash export
    }
  }
  return text.replace(/^['"]|['"]$/g, '');
}

function parseFrontmatter(content) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (!match) return { frontmatter: {}, body: content };

  const yamlText = match[1];
  const body = content.slice(match[0].length);

  const frontmatter = {};
  let currentKey = null;
  const lines = yamlText.split(/\r?\n/);
  for (const line of lines) {
    if (!line.trim()) continue;

    if (line.trim().startsWith('-') && currentKey) {
      if (!Array.isArray(frontmatter[currentKey])) {
        frontmatter[currentKey] = [];
      }
      const val = parseScalar(line.trim().slice(1).trim());
      frontmatter[currentKey].push(val);
      continue;
    }

    const colonIndex = line.indexOf(':');
    if (colonIndex !== -1) {
      const key = line.slice(0, colonIndex).trim();
      const val = parseScalar(line.slice(colonIndex + 1).trim());
      currentKey = key;
      if (val) {
        frontmatter[key] = val;
      } else {
        frontmatter[key] = [];
      }
    }
  }

  return { frontmatter, body };
}

/**
 * Emit an `npx skills add`-compatible pack from the parsed skills.
 * Produces `<out>/manifest.json` (vercel-labs/skills schema, as used by
 * forcedotcom/sf-skills) plus a copy of every skill folder under `<out>/skills/`.
 */
async function exportPack(parsedSkills, outOption) {
  const outDir = path.resolve(process.cwd(), outOption || 'sfdt-skills-pack');
  if (!outOption) assertNoLinkOut(process.cwd(), outDir);
  for (const name of ['skills', 'manifest.json', 'README.md']) assertNoLinkOut(outDir, path.join(outDir, name));

  const allFiles = (await glob('**/*', { cwd: SKILLS_DIR, nodir: true }))
    .map((f) => f.split(path.sep).join('/'))
    .filter((f) => !isEvalFile(f));

  // GUARD(test: test/commands/skills.test.js::writes a manifest.json and copies each skill folder): renamed skills would leave stale folders in the pack
  await fs.emptyDir(path.join(outDir, 'skills'));

  const manifestSkills = [];
  for (const skill of parsedSkills) {
    const folderRel = path.dirname(skill.file).split(path.sep).join('/');
    const prefix = `${folderRel}/`;
    const files = allFiles
      .filter((f) => f.startsWith(prefix))
      .map((f) => f.slice(prefix.length))
      .sort((a, b) => (a === 'SKILL.md' ? -1 : b === 'SKILL.md' ? 1 : a.localeCompare(b)));

    await fs.copy(path.join(SKILLS_DIR, folderRel), path.join(outDir, 'skills', folderRel), {
      filter: (src) => !isEvalFile(path.relative(SKILLS_DIR, src)),
    });

    manifestSkills.push({
      name: skill.name,
      path: `skills/${folderRel}/SKILL.md`,
      folderPath: `skills/${folderRel}`,
      category: skill.name.startsWith('sfdt') ? 'sfdt' : 'salesforce',
      files,
      description: skill.description,
    });
  }

  const manifest = {
    version: 1,
    generatedAt: new Date().toISOString(),
    skills: manifestSkills,
  };
  const manifestPath = path.join(outDir, 'manifest.json');
  await fs.writeJson(manifestPath, manifest, { spaces: 2 });

  // GUARD(test: test/commands/skills.test.js::bumps the mirror README "Synced from" footer from package.json): mirror README version would drift
  const readmePath = path.join(outDir, 'README.md');
  let readmeSynced = false;
  if (await fs.pathExists(readmePath)) {
    const { version } = await fs.readJson(path.resolve(SKILLS_DIR, '..', 'package.json'));
    const readme = await fs.readFile(readmePath, 'utf-8');
    const footerRe = /Synced from `@sfdt\/cli` v\d+\.\d+\.\d+\./;
    const updated = readme.replace(footerRe, `Synced from \`@sfdt/cli\` v${version}.`);
    if (updated !== readme) {
      await fs.writeFile(readmePath, updated, 'utf-8');
      readmeSynced = true;
    }
  }

  const cwd = process.cwd();
  return {
    skillsCount: manifestSkills.length,
    outDir: path.relative(cwd, outDir) || '.',
    manifest: path.relative(cwd, manifestPath),
    skills: manifestSkills.map((s) => s.name),
    readmeSynced,
  };
}

export function registerSkillsCommand(program) {
  const skills = program
    .command('skills')
    .description('Manage sfdt agent skills');

  skills
    .command('export')
    .description('Export the bundled agent skills into a project, one folder per skill, or as a pack')
    .requiredOption(
      '--target <target>',
      'Layout to write: agents (.agents/skills + AGENTS.md, the layout Codex, Cursor and Windsurf document; not tested with those agents) | claude (.claude/skills) | pack; cursor, codex and windsurf are deprecated aliases of agents',
    )
    .option(
      '--out <dir>',
      'Output directory for --target pack (default: ./sfdt-skills-pack)',
    )
    .option('--json', 'Emit the result as JSON')
    .action(async (options) => {
      const jsonMode = !!options.json;
      const warnings = [];
      try {
        const requestedTarget = options.target.toLowerCase();
        const { target, deprecation } = resolveExportTarget(requestedTarget);
        const validTargets = [AGENTS_TARGET, 'claude', 'pack', ...Object.keys(DEPRECATED_TARGET_ALIASES)];
        if (!validTargets.includes(requestedTarget)) {
          throw new Error(
            `--target must be one of: ${validTargets.join(', ')}. Got: ${options.target}`,
          );
        }
        if (deprecation) {
          // GUARD(test: test/commands/skills.test.js::still works as a deprecated alias of agents): deprecation note on stdout corrupts --json
          process.stderr.write(`${deprecation}\n`);
          warnings.push(deprecation);
        }

        if (!(await fs.pathExists(SKILLS_DIR))) {
          throw new Error(`Skills directory not found at: ${SKILLS_DIR}`);
        }

        // GUARD(test: test/commands/skills.test.js::orders manifest skills deterministically regardless of glob order): unsorted glob makes spurious pack diffs
        const skillFiles = (await glob('**/SKILL.md', { cwd: SKILLS_DIR, absolute: true })).sort(
          (a, b) => a.localeCompare(b),
        );
        if (skillFiles.length === 0) {
          throw new Error(`No SKILL.md files found under ${SKILLS_DIR}`);
        }

        const parsedSkills = [];
        for (const file of skillFiles) {
          const content = await fs.readFile(file, 'utf-8');
          const { frontmatter, body } = parseFrontmatter(content);
          parsedSkills.push({
            file: path.relative(SKILLS_DIR, file),
            name: frontmatter.name || path.basename(path.dirname(file)),
            description: frontmatter.description || '',
            body: body.trim(),
          });
        }

        if (target === 'pack') {
          const result = await exportPack(parsedSkills, options.out);
          if (jsonMode) {
            emitJson({ ok: true, target, ...result });
          } else {
            console.log(chalk.green(`\n✓ Exported ${result.skillsCount} skills as an npx-skills pack!`));
            console.log(`  Output: ${chalk.dim(result.outDir)}`);
            console.log(`  Manifest: ${chalk.dim(result.manifest)}`);
            console.log(chalk.dim(`\n  Install with:  npx skills add ${result.outDir}`));
            console.log('');
          }
          return;
        }

        const cwd = process.cwd();
        const layout = target === 'claude' ? exportClaudeLayout : exportAgentsLayout;
        const { files, notes } = await layout(parsedSkills, { skillsDir: SKILLS_DIR, cwd });
        for (const note of notes) {
          process.stderr.write(`${note}\n`);
          warnings.push(note);
        }

        if (jsonMode) {
          emitJson(
            {
              ok: true,
              target,
              requestedTarget,
              skillsCount: parsedSkills.length,
              files: files.map((f) => path.relative(cwd, f)),
            },
            { warnings },
          );
        } else {
          console.log(chalk.green(`\n✓ Exported ${parsedSkills.length} skills (${target} layout)`));
          console.log(`  Written:`);
          for (const f of files) {
            console.log(`    ${chalk.dim(path.relative(cwd, f))}`);
          }
          console.log('');
        }
      } catch (err) {
        if (jsonMode) {
          emitJsonError(err, { warnings });
        } else {
          console.error(chalk.red(`skills export failed: ${err.message}`));
          process.exitCode = resolveExitCode(err);
        }
      }
    });
}
