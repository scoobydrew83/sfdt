import { SfdtMcpServer } from '../lib/mcp-server.js';
import { cleanupParkedResults } from '../lib/mcp-parking.js';
import { loadConfig } from '../lib/config.js';
import { print } from '../lib/output.js';
import { ExitCode } from '../lib/exit-codes.js';
import { TOOLSETS } from '../lib/mcp-toolsets.js';

export function registerMcpCommand(program) {
  const mcp = program
    .command('mcp')
    .description('Manage the Model Context Protocol (MCP) server');

  mcp
    .command('start')
    .description('Start the sfdt MCP server in stdio mode')
    .option('--toolsets <list>', `Offer only the tools of these groups (comma-separated): ${TOOLSETS.join(', ')} (default: all; env SFDT_MCP_TOOLSETS)`)
    .option('--read-only', 'Offer no tool that changes an org or writes files into the project, and refuse a call to one; sfdt still writes its own logs and caches (env SFDT_MCP_READ_ONLY=true)')
    .action(async (options) => {
      let server;
      try {
        server = new SfdtMcpServer({ toolsets: options.toolsets, readOnly: options.readOnly });
      } catch (err) {
        print.error(err.message);
        process.exitCode = ExitCode.CONFIG_ERROR;
        return;
      }
      await server.start();
    });

  mcp
    .command('cleanup')
    .description('Purge expired parked results from the cache directory')
    .action(async () => {
      try {
        const config = await loadConfig();
        const count = await cleanupParkedResults(config);
        print.success(`Cleaned up ${count} expired parked result file(s).`);
      } catch (err) {
        print.error(`Cleanup failed: ${err.message}`);
        process.exitCode = 1;
      }
    });
}
