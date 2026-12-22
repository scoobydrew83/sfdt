import { describe, it, expect } from 'vitest';
import { parseCsv, apiVersionBand, countCallsByApiVersion } from '../../src/lib/api-usage-log.js';

describe('api-usage-log', () => {
  it('U113: parses quoted CSV fields with commas, escaped quotes, newlines and CRLF', () => {
    const csv = '"A","B"\r\n"x, y","say ""hi"""\r\n"multi\nline",""\r\n';
    expect(parseCsv(csv)).toEqual([
      ['A', 'B'],
      ['x, y', 'say "hi"'],
      ['multi\nline', ''],
    ]);
  });

  it('U113: bands 30.0 and below as retired, 31.0-40.0 as deprecated, 41.0 and later as current', () => {
    expect(apiVersionBand('7.0')).toBe('retired');
    expect(apiVersionBand('30.0')).toBe('retired');
    expect(apiVersionBand('31')).toBe('deprecated');
    expect(apiVersionBand('40.0')).toBe('deprecated');
    expect(apiVersionBand('41.0')).toBeNull();
    expect(apiVersionBand('66.0')).toBeNull();
    expect(apiVersionBand('')).toBeNull();
    expect(apiVersionBand('n/a')).toBeNull();
  });

  it('U113: counts calls by API_VERSION, merging "29" and "29.0", and counts blank versions in the total only', () => {
    const csv = '"EVENT_TYPE","API_VERSION"\n"ApiTotalUsage","29"\n"ApiTotalUsage","29.0"\n"ApiTotalUsage",""\n"ApiTotalUsage","66.0"\n';
    const r = countCallsByApiVersion(csv);
    expect(r.hasVersionColumn).toBe(true);
    expect(r.total).toBe(4);
    expect(Object.fromEntries(r.byVersion)).toEqual({ '29.0': 2, '66.0': 1 });
  });

  it('U113: reports a missing API_VERSION column instead of zero calls', () => {
    expect(countCallsByApiVersion('"EVENT_TYPE","URI"\n"ApiTotalUsage","/x"\n').hasVersionColumn).toBe(false);
  });
});
