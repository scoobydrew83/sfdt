import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';
import { glob } from 'glob';
import inquirer from 'inquirer';
import { detectProject, getProjectRoot } from '../lib/project-detect.js';
import { print } from '../lib/output.js';
import { resolveExitCode } from '../lib/exit-codes.js';
import { AI_PROVIDERS, resolveInitOptions, defaultAnswers, orgQuestions } from '../lib/init-options.js';

const CONFIG_DIR = '.sfdt';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE_PATH = path.join(__dirname, '../templates/sfdt.config.json');

async function buildConfigTemplate({ projectName, defaultOrg, features, releaseNotesDir, coverageThreshold, ai, manifestLayout }) {
  const template = await fs.readJson(TEMPLATE_PATH);
  return {
    ...template,
    projectName,
    defaultOrg,
    releaseNotesDir,
    manifestLayout: manifestLayout || 'flat',
    deployment: {
      ...template.deployment,
      coverageThreshold,
    },
    features: {
      ...template.features,
      ai: features.ai,
    },
    // Only write the keys the chosen provider needs. The http-specific keys
    // (baseURL/apiKeyEnv) are included by the caller only for provider === 'http',
    // so non-http configs stay clean (no inert baseURL/headers/timeoutMs clutter).
    ai: {
      ...ai,
      model: ai.model || '',
    },
  };
}

function buildEnvironmentsTemplate(defaultOrg) {
  return {
    default: defaultOrg,
    orgs: [{ alias: defaultOrg, type: 'development', description: 'Default development org' }],
  };
}

function buildPullConfigTemplate() {
  return {
    metadataTypes: [
      'ApexClass',
      'ApexTrigger',
      'LightningComponentBundle',
      'CustomObject',
      'CustomField',
      'Layout',
      'FlexiPage',
      'PermissionSet',
      'Flow',
    ],
    targetDir: 'force-app/main/default',
  };
}

function buildTestConfigTemplate(coverageThreshold, testClasses, apexClasses) {
  return {
    coverageThreshold,
    testLevel: 'RunLocalTests',
    suites: [],
    testClasses,
    apexClasses,
  };
}

export function registerInitCommand(program) {
  program
    .command('init')
    .description('Initialize sfdt configuration for a Salesforce DX project')
    .option('--org <alias>', 'Default org alias (enough to run without a terminal)')
    .option('--project-name <name>', 'Project name (default: the name in sfdx-project.json)')
    .option('--coverage-threshold <percent>', 'Code coverage threshold, 0-100 (default: 75)')
    .option('--ai-provider <provider>', `Enable AI features with this provider: ${AI_PROVIDERS.join(', ')}`)
    .option('--no-ai', 'Disable AI features')
    .option('--release-notes-dir <dir>', 'Release notes directory (default: release-notes)')
    .option('--yes', 'Ask nothing: flags, then defaults; the org is the target-org of the Salesforce CLI unless --org is given')
    .option('--force', 'Overwrite an existing .sfdt configuration without asking')
    .action(async (options) => {
      try {
        const { asks, given } = resolveInitOptions(options);

        let projectRoot;
        try {
          projectRoot = getProjectRoot();
        } catch {
          print.error(
            'No sfdx-project.json found in this directory or any parent.\n' +
              '  Make sure you are inside a Salesforce DX project.\n' +
              '  Create one with: sf template generate project --name my-project',
          );
          process.exitCode = 1;
          return;
        }

        const configDir = path.join(projectRoot, CONFIG_DIR);

        if (!options.force && (await fs.pathExists(configDir))) {
          if (!asks) {
            throw new Error(`Configuration already exists at ${configDir}. Nothing was changed; pass --force to overwrite it.`);
          }
          print.warning(`Configuration already exists at ${configDir}`);
          const { overwrite } = await inquirer.prompt([
            {
              type: 'confirm',
              name: 'overwrite',
              message: 'Overwrite existing configuration?',
              default: false,
            },
          ]);
          if (!overwrite) {
            print.info('Init cancelled.');
            return;
          }
        }

        print.header('sfdt init');

        const project = await detectProject(projectRoot);

        const questions = [
          {
            type: 'input',
            name: 'projectName',
            message: 'Project name:',
            default: project.name,
          },
          ...(asks && given.defaultOrg === undefined ? await orgQuestions() : []),
          {
            type: 'number',
            name: 'coverageThreshold',
            message: 'Code coverage threshold (%):',
            default: 75,
            validate: (val) =>
              (Number.isInteger(val) && val >= 0 && val <= 100) ||
              'Must be an integer between 0 and 100',
          },
          {
            type: 'confirm',
            name: 'aiEnabled',
            message: 'Enable AI-powered features?',
            default: true,
          },
          {
            type: 'select',
            name: 'aiProvider',
            message: 'AI provider:',
            choices: [
              { name: 'Claude (requires Claude Code CLI)', value: 'claude' },
              { name: 'Gemini (requires Gemini CLI)', value: 'gemini' },
              { name: 'OpenAI/Codex (requires Codex CLI)', value: 'openai' },
              { name: 'HTTP (OpenAI-compatible: Ollama / OpenRouter / MiniMax)', value: 'http' },
            ],
            default: 'claude',
            when: (ans) => ans.aiEnabled,
          },
          {
            type: 'input',
            name: 'aiBaseURL',
            message: 'HTTP endpoint base URL (e.g. http://localhost:11434/v1 for Ollama):',
            default: 'http://localhost:11434/v1',
            when: (ans) => ans.aiEnabled && ans.aiProvider === 'http',
          },
          {
            type: 'input',
            name: 'aiModel',
            message: 'Model name (e.g. llama3.1, openrouter/auto):',
            when: (ans) => ans.aiEnabled && ans.aiProvider === 'http',
          },
          {
            type: 'input',
            name: 'aiApiKeyEnv',
            message: 'Name of the env var holding your API key (leave blank for Ollama / no auth):',
            when: (ans) => ans.aiEnabled && ans.aiProvider === 'http',
          },
          {
            type: 'input',
            name: 'releaseNotesDir',
            message: 'Release notes output directory:',
            default: 'release-notes',
          },
        ];
        const answers = asks
          ? { ...(await inquirer.prompt(questions.filter((q) => given[q.name] === undefined), given)), ...given }
          : await defaultAnswers(given, project);
        // "Another org" in the list: the alias was typed.
        answers.defaultOrg = (answers.defaultOrg ?? answers.otherOrg).trim();

        // Auto-scan for test classes and apex classes
        const spinner = (await import('../lib/output.js')).createSpinner(
          'Scanning for Apex classes...',
        );
        spinner.start();

        const packageDirs = project.packageDirectories.map((d) => d.absolutePath);
        let testClasses = [];
        let apexClasses = [];

        for (const dir of packageDirs) {
          const testMatches = await glob('**/classes/*Test.cls', { cwd: dir });
          testClasses.push(...testMatches.map((f) => path.basename(f, '.cls')));

          const allMatches = await glob('**/classes/*.cls', { cwd: dir });
          const nonTest = allMatches.filter(
            (f) => !f.endsWith('Test.cls') && !f.endsWith('.cls-meta.xml'),
          );
          apexClasses.push(...nonTest.map((f) => path.basename(f, '.cls')));
        }

        // Deduplicate
        testClasses = [...new Set(testClasses)].sort();
        apexClasses = [...new Set(apexClasses)].sort();

        spinner.succeed(
          `Found ${testClasses.length} test classes and ${apexClasses.length} Apex classes`,
        );

        // Prompt for manifest layout when multiple packages detected
        let manifestLayout = 'flat';
        if (project.packageDirectories.length > 1 && !asks) {
          manifestLayout = 'subpath';
        } else if (project.packageDirectories.length > 1) {
          const { useSubpath } = await inquirer.prompt([
            {
              type: 'confirm',
              name: 'useSubpath',
              message: `Your project has ${project.packageDirectories.length} package directories. Use subpath manifest layout? (recommended for multi-package projects)`,
              default: true,
            },
          ]);
          if (useSubpath) manifestLayout = 'subpath';
        }

        // Create .sfdt/ directory
        await fs.ensureDir(configDir);

        const config = await buildConfigTemplate({
          projectName: answers.projectName,
          defaultOrg: answers.defaultOrg,
          releaseNotesDir: answers.releaseNotesDir,
          coverageThreshold: answers.coverageThreshold,
          features: {
            ai: answers.aiEnabled,
            notifications: false,
            releaseManagement: true,
          },
          ai: {
            provider: answers.aiProvider || 'claude',
            model: answers.aiModel || '',
            ...(answers.aiProvider === 'http'
              ? {
                  baseURL: answers.aiBaseURL || '',
                  apiKeyEnv: answers.aiApiKeyEnv || '',
                }
              : {}),
          },
          manifestLayout,
        });

        const environments = buildEnvironmentsTemplate(answers.defaultOrg);
        const pullConfig = buildPullConfigTemplate();
        const testConfig = buildTestConfigTemplate(
          answers.coverageThreshold,
          testClasses,
          apexClasses,
        );

        const files = [
          { name: 'config.json', data: config },
          { name: 'environments.json', data: environments },
          { name: 'pull-config.json', data: pullConfig },
          { name: 'test-config.json', data: testConfig },
        ];

        for (const file of files) {
          await fs.writeJson(path.join(configDir, file.name), file.data, { spaces: 2 });
        }

        // Summary
        print.header('Initialization Complete');

        print.success(`Created ${configDir}/`);
        for (const file of files) {
          print.step(`  ${file.name}`);
        }

        console.log('');
        print.info('Detected project settings:');
        print.step(`  Project: ${answers.projectName}`);
        print.step(`  Default org: ${answers.defaultOrg}`);
        print.step(`  Coverage threshold: ${answers.coverageThreshold}%`);
        print.step(`  AI features: ${answers.aiEnabled ? `enabled (${answers.aiProvider || 'claude'})` : 'disabled'}`);
        print.step(`  Test classes: ${testClasses.length}`);
        print.step(`  Apex classes: ${apexClasses.length}`);

        console.log('');
        print.warning('Recommended: add the following to your .gitignore:');
        print.step('  .sfdt/*.local.json');
        // `prompts.json` holds the instruction text handed to your AI provider,
        // including the write-capable auto-fix loop. Committed, it ships with
        // every clone as attacker-controlled input — which is why `getPrompt`
        // ignores overrides unless SFDT_ALLOW_UNSAFE_CONFIG=1 (sfdt-private#14,
        // H1). Gitignoring it does not change that gate; it keeps *your*
        // prompts from becoming the next cloner's untrusted input.
        print.step('  .sfdt/prompts.json');
        // Parked MCP results: whole tool payloads over the inline threshold —
        // Apex debug logs, SOQL rows. Redacted and 0600 on disk as of
        // sfdt-private#21, but there is no reason for them in version control,
        // and this list is where people look. (`cache/` is derived data too.)
        print.step('  .sfdt/cache/');
        console.log('');
      } catch (err) {
        print.error(`Init failed: ${err.message}`);
        process.exitCode = resolveExitCode(err);
      }
    });
}
