import { readFileSync } from 'fs';
import os from 'os';
import crypto from 'crypto';
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { loadConfig } from '../lib/config.js';
import { print, printSplash } from '../lib/output.js';
import { startGuiServer } from '../lib/gui-server/index.js';
import { DEFAULT_UI_PORT } from '../lib/ui-port.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(
  readFileSync(path.resolve(__dirname, '..', '..', 'package.json'), 'utf-8'),
);

export function registerUiCommand(program) {
  program
    .command('ui')
    .description('Launch the local SFDT web dashboard (test results, drift, preflight)')
    .option('-p, --port <number>', 'Port to listen on', String(DEFAULT_UI_PORT))
    .option('--no-open', 'Do not automatically open the browser')
    .action(async (options) => {
      const port = parseInt(options.port, 10) || DEFAULT_UI_PORT;

      let config;
      try {
        config = await loadConfig();
      } catch {
        config = { _projectRoot: process.cwd() };
      }

      printSplash({ version: pkg.version, size: 'block' });

      let server;
      try {
        server = await startGuiServer(port, config, pkg.version);
      } catch (err) {
        if (err.code === 'EADDRINUSE') {
          print.error(`Port ${port} is already in use. Try: sfdt ui --port <other>`);
        } else {
          print.error(`Failed to start server: ${err.message}`);
        }
        process.exitCode = 1;
        return;
      }

      // GUARD(test: test/commands/ui.test.js::prints the launch URL with the auth token so it is copy-pasteable): bare URL gives a 401
      const url = `http://localhost:${port}?token=${server.launchToken}`;
      print.success(`Dashboard running at ${url}`);
      print.info('Open the URL above — it includes a one-time auth token (regenerated each launch).');
      print.info('Press Ctrl+C to stop.');

      // GUARD(test: test/commands/ui.test.js::never passes the launch token to open): token in argv is readable by other users
      if (options.open !== false) {
        let stub;
        try {
          const { default: open } = await import('open');
          stub = path.join(os.tmpdir(), `sfdt-launch-${crypto.randomBytes(8).toString('hex')}.html`);
          await fs.writeFile(
            stub,
            `<!doctype html><meta charset="utf-8"><title>Opening sfdt…</title>` +
              `<meta http-equiv="refresh" content="0;url=${url}">` +
              `<p>Opening <a href="${url}">the sfdt dashboard</a>…</p>`,
            { mode: 0o600 },
          );
          // GUARD(test: test/commands/ui.test.js::an encoded file URL, not a joined string): string-built file URL is malformed on Windows
          await open(pathToFileURL(stub).href);
        } catch {
          print.info(`Open ${url} in your browser.`);
        } finally {
          if (stub) {
            // GUARD(test: test/commands/ui.test.js::keeps the stub until the browser has had time to read it, then removes it): deleting the stub at once breaks the browser redirect
            setTimeout(() => { fs.remove(stub).catch(() => {}); }, 15_000).unref?.();
          }
        }
      }

      const shutdown = () => {
        server.close(async () => {
          await server.cleanup?.();
          process.exit(0);
        });
      };
      process.on('SIGINT', () => {
        print.info('\nStopping dashboard…');
        shutdown();
      });
      process.on('SIGTERM', shutdown);
    });
}
