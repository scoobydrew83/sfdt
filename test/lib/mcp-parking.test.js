import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'path';

vi.mock('fs-extra', () => {
  return {
    default: {
      ensureDir: vi.fn(),
      writeFile: vi.fn(),
      pathExists: vi.fn(),
      readFile: vi.fn(),
      readdir: vi.fn(),
      stat: vi.fn(),
      remove: vi.fn(),
    },
  };
});

import fs from 'fs-extra';
import { parkIfNeeded, getParkedResult, cleanupParkedResults } from '../../src/lib/mcp-parking.js';

beforeEach(() => {
  vi.resetAllMocks();
});

describe('MCP Parking', () => {
  const config = {
    _configDir: '/fake/project/.sfdt',
    _projectRoot: '/fake/project',
    mcp: {
      parking: {
        enabled: true,
        thresholdBytes: 100,
        ttlSeconds: 60,
      },
    },
  };

  describe('parkIfNeeded', () => {
    it('returns undefined without throwing when payload is undefined', async () => {
      const result = await parkIfNeeded(undefined, config);
      expect(result).toBeUndefined();
    });

    it('returns original payload if parking is disabled', async () => {
      const disabledConfig = {
        ...config,
        mcp: { parking: { enabled: false } },
      };
      const payload = { data: 'some small or large data' };
      const result = await parkIfNeeded(payload, disabledConfig);
      expect(result).toBe(payload);
    });

    it('returns original payload if size is below threshold', async () => {
      const payload = { msg: 'short' };
      const result = await parkIfNeeded(payload, config);
      expect(result).toBe(payload);
    });

    it('parks payload, writes to file, and returns envelope if above threshold', async () => {
      const payload = {
        data: 'a'.repeat(200),
      };
      fs.ensureDir.mockResolvedValue(undefined);
      fs.writeFile.mockResolvedValue(undefined);

      const result = await parkIfNeeded(payload, config);

      expect(fs.ensureDir).toHaveBeenCalledWith('/fake/project/.sfdt/cache/parked');
      expect(fs.writeFile).toHaveBeenCalled();
      expect(result._parked).toBe(true);
      expect(result.ref).toMatch(/^parked:\/\/[a-f0-9-]{36}$/);
      expect(result.byteSize).toBeGreaterThan(100);
      expect(result.preview).toContain('a'.repeat(200));
      expect(result.ttlMs).toBe(60_000);
      expect(result.cacheScope).toBe('session');
      expect(result.expiresAt).toBeUndefined();
    });

    it('honors mcp.parking.cacheScope config override', async () => {
      const scopedConfig = {
        ...config,
        mcp: {
          parking: { ...config.mcp.parking, cacheScope: 'user' },
        },
      };
      fs.ensureDir.mockResolvedValue(undefined);
      fs.writeFile.mockResolvedValue(undefined);

      const result = await parkIfNeeded({ data: 'a'.repeat(200) }, scopedConfig);
      expect(result._parked).toBe(true);
      expect(result.cacheScope).toBe('user');
    });

    it('handles string payload above threshold', async () => {
      const payload = 'b'.repeat(200);
      fs.ensureDir.mockResolvedValue(undefined);
      fs.writeFile.mockResolvedValue(undefined);

      const result = await parkIfNeeded(payload, config);

      expect(result._parked).toBe(true);
      expect(result.ref).toMatch(/^parked:\/\/[a-f0-9-]{36}$/);
      expect(result.preview).toBe('b'.repeat(200));
    });

    it('truncates preview if too long', async () => {
      const payload = { data: 'c'.repeat(2000) };
      fs.ensureDir.mockResolvedValue(undefined);
      fs.writeFile.mockResolvedValue(undefined);

      const result = await parkIfNeeded(payload, config);

      expect(result.preview.length).toBeLessThanOrEqual(1030);
      expect(result.preview).toContain('... (truncated preview)');
    });
  });

  describe('getParkedResult', () => {
    it('throws error if ref is invalid format', async () => {
      await expect(getParkedResult('not-parked://uuid', config)).rejects.toThrow(
        'Invalid parked result reference format',
      );
    });

    it('throws error if UUID is invalid', async () => {
      await expect(getParkedResult('parked://invalid-uuid-format', config)).rejects.toThrow(
        'Invalid parked UUID format',
      );
    });

    it('throws error if file does not exist', async () => {
      fs.pathExists.mockResolvedValue(false);
      const ref = `parked://12345678-1234-1234-1234-1234567890ab`;
      await expect(getParkedResult(ref, config)).rejects.toThrow(
        'Parked result not found or expired',
      );
    });

    it('returns parsed json if file exists and contains json', async () => {
      const payload = { hello: 'world' };
      fs.pathExists.mockResolvedValue(true);
      fs.readFile.mockResolvedValue(JSON.stringify(payload));

      const ref = `parked://12345678-1234-1234-1234-1234567890ab`;
      const result = await getParkedResult(ref, config);

      expect(fs.readFile).toHaveBeenCalledWith(
        '/fake/project/.sfdt/cache/parked/12345678-1234-1234-1234-1234567890ab.json',
        'utf8',
      );
      expect(result).toEqual(payload);
    });

    it('returns raw text if json parse fails', async () => {
      fs.pathExists.mockResolvedValue(true);
      fs.readFile.mockResolvedValue('raw text data');

      const ref = `parked://12345678-1234-1234-1234-1234567890ab`;
      const result = await getParkedResult(ref, config);
      expect(result).toBe('raw text data');
    });
  });

  describe('cleanupParkedResults', () => {
    it('returns 0 if cache directory does not exist', async () => {
      fs.pathExists.mockResolvedValue(false);
      const count = await cleanupParkedResults(config);
      expect(count).toBe(0);
    });

    it('removes expired files and ignores non-expired or invalid files', async () => {
      fs.pathExists.mockResolvedValue(true);
      fs.readdir.mockResolvedValue([
        'expired.json',
        'fresh.json',
        'readme.txt',
      ]);

      const now = Date.now();
      fs.stat.mockImplementation(async (filePath) => {
        if (filePath.endsWith('expired.json')) {
          return { mtimeMs: now - 120 * 1000 };
        }
        if (filePath.endsWith('fresh.json')) {
          return { mtimeMs: now - 10 * 1000 };
        }
        return { mtimeMs: now };
      });

      fs.remove.mockResolvedValue(undefined);

      const count = await cleanupParkedResults(config);

      expect(fs.remove).toHaveBeenCalledWith('/fake/project/.sfdt/cache/parked/expired.json');
      expect(fs.remove).not.toHaveBeenCalledWith('/fake/project/.sfdt/cache/parked/fresh.json');
      expect(count).toBe(1);
    });
  });
});

describe('parked payloads are 0600 and redacted (issue #21)', () => {
  const config = { _configDir: '/project/.sfdt' };
  const big = (s) => s.padEnd(200_000, ' ');

  beforeEach(() => {
    vi.clearAllMocks();
    fs.ensureDir.mockResolvedValue(undefined);
    fs.writeFile.mockResolvedValue(undefined);
  });

  it('writes with mode 0600', async () => {
    await parkIfNeeded({ rows: big('x') }, config);
    expect(fs.writeFile).toHaveBeenCalled();
    const opts = fs.writeFile.mock.calls[0][2];
    expect(opts).toMatchObject({ mode: 0o600 });
  });

  it('redacts a session id before it reaches disk', async () => {
    const SECRET = '00Dxx00000abcdEAA!secretvalue';
    await parkIfNeeded({ log: big(`token=${SECRET}`) }, config);
    expect(fs.writeFile).toHaveBeenCalled();
    expect(String(fs.writeFile.mock.calls[0][1])).not.toContain(SECRET);
  });

  it('leaves a small payload inline, unparked', async () => {
    const small = { rows: [1, 2, 3] };
    expect(await parkIfNeeded(small, config)).toBe(small);
    expect(fs.writeFile).not.toHaveBeenCalled();
  });
});

describe('redaction operates on the object, not its serialization (issue #23)', () => {
  const config = { _configDir: '/project/.sfdt' };
  const pad = (s) => s + ' '.repeat(80_000);

  beforeEach(() => {
    vi.clearAllMocks();
    fs.ensureDir.mockResolvedValue(undefined);
    fs.writeFile.mockResolvedValue(undefined);
  });

  it('does not drop records between two PEM bookends', async () => {
    const records = Array.from({ length: 8 }, (_, i) => ({
      Id: `500${i}`,
      Description:
        i === 1 ? '-----BEGIN PRIVATE KEY-----'
          : i === 6 ? '-----END PRIVATE KEY-----'
            : pad(`row ${i}`),
    }));
    await parkIfNeeded({ records }, config);

    const written = JSON.parse(String(fs.writeFile.mock.calls[0][1]));
    expect(written.records).toHaveLength(8);
    expect(written.records.map((r) => r.Id)).toEqual(records.map((r) => r.Id));
  });

  it('applies the SENSITIVE_KEYS backstop that only the object branch has', async () => {
    await parkIfNeeded(
      { password: 'Hunter2!', sessionId: 'abc', nested: { access_token: pad('plain') } },
      config,
    );

    const written = String(fs.writeFile.mock.calls[0][1]);
    expect(written).not.toContain('Hunter2!');
    expect(written).toContain('[REDACTED]');
    expect(JSON.parse(written).nested.access_token).toBe('[REDACTED]');
  });

  it('redacts a whole value below a sensitive key, which redacting the text would miss', async () => {
    await parkIfNeeded({ password: ['Hunter2!'], rows: pad('x') }, config);
    expect(String(fs.writeFile.mock.calls[0][1])).not.toContain('Hunter2!');
  });

  it('builds the preview from the redacted payload', async () => {
    const SECRET = '00Dxx00000abcdEAA!secretvalue';
    const rows = await parkIfNeeded([{ log: `token=${SECRET}` }, { log: pad('x') }], config);
    expect(rows.preview).toContain('log');
    expect(rows.preview).not.toContain('secretvalue');
  });

  it('still redacts a payload that arrives already serialized', async () => {
    const SECRET = '00Dxx00000abcdEAA!secretvalue';
    await parkIfNeeded(pad(`token=${SECRET}`), config);
    expect(String(fs.writeFile.mock.calls[0][1])).not.toContain(SECRET);
  });
});
