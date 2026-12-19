import { describe, it, expect } from 'vitest';
import * as prompts from '../../src/lib/prompts.js';

const { getPrompt } = prompts;

// The built-in review and explain prompts, read without a config dir (no overrides).

describe('review prompt: security guidance (U059)', () => {
  it('U059: the Security rubric line recommends WITH USER_MODE and AccessLevel.USER_MODE, not WITH SECURITY_ENFORCED', async () => {
    const text = await getPrompt('review');
    const line = text.split('\n').find((l) => l.startsWith('- Security:'));
    expect(line).toBeDefined();
    expect(line).toContain('WITH USER_MODE');
    expect(line).toContain('AccessLevel.USER_MODE');
    // SECURITY_ENFORCED may only appear as something to flag, never as the fix.
    expect(text).not.toMatch(/missing WITH SECURITY_ENFORCED/);
    for (const l of text.split('\n').filter((x) => x.includes('SECURITY_ENFORCED'))) {
      expect(l).toMatch(/never recommend/i);
    }
  });

  it('U059: the security guidance follows sourceApiVersion (below 67.0: system mode by default)', () => {
    expect(typeof prompts.reviewSecurityGuidance).toBe('function');
    const below = prompts.reviewSecurityGuidance('66.0');
    expect(below).toContain('API 66.0');
    expect(below).toMatch(/system mode/i);
    expect(below).toContain('WITH USER_MODE');
    expect(below).toContain('AccessLevel.USER_MODE');
    expect(below).toMatch(/WITH SECURITY_ENFORCED[^\n]*does not compile at API 67\.0/);
  });

  it('U059: the security guidance follows sourceApiVersion (67.0 and later: user mode by default)', () => {
    const at = prompts.reviewSecurityGuidance('67.0');
    expect(at).toContain('API 67.0');
    expect(at).toMatch(/user mode by default/i);
    expect(at).toMatch(/WITH SECURITY_ENFORCED[^\n]*does not compile/);
    expect(at).toMatch(/SYSTEM_MODE/);
    expect(prompts.reviewSecurityGuidance('68.0')).toMatch(/user mode by default/i);
  });

  it('U059: an unknown sourceApiVersion is named as unknown and gets both rules', () => {
    const unknown = prompts.reviewSecurityGuidance(undefined);
    expect(unknown).toMatch(/unknown/i);
    expect(unknown).toContain('WITH USER_MODE');
    expect(unknown).toMatch(/WITH SECURITY_ENFORCED[^\n]*does not compile at API 67\.0/);
  });
});
