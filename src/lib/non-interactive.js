/**
 * Is there nobody at the other end to answer a prompt?
 *
 * True when stdin is not a terminal (CI, a pipe, a program that starts sfdt) or
 * when the caller says so with SFDT_NON_INTERACTIVE=true (the MCP server and
 * the dashboard do). A command must then neither prompt nor start a session
 * that waits for input.
 *
 * @returns {boolean}
 */
export function isNonInteractive() {
  return process.env.SFDT_NON_INTERACTIVE === 'true' || !process.stdin.isTTY;
}
