import { execa } from './exec.js';

export async function isToolAvailable(bin, versionArgs = ['--version']) {
  try {
    const { exitCode, stdout } = await execa(bin, versionArgs, { reject: false });
    if (exitCode === 0) {
      const version = String(stdout ?? '').split('\n')[0].trim() || null;
      return { available: true, version };
    }
    return { available: false, version: null };
  } catch {
    return { available: false, version: null };
  }
}
