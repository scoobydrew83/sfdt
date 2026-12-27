import { describe, it, expect } from 'vitest';
import { dynamicParts, errorBoundNames, flattensAnError } from './error-source-scan.js';

const names = (source: string) => errorBoundNames(source).holdsError;

describe('error-source-scan guards', () => {
  it('flattens toString only on an error receiver', () => {
    expect(flattensAnError('err.toString()', new Set())).toBe(true);
    expect(flattensAnError('response.toString()', new Set())).toBe(false);
  });

  it('follows an optional link to a collection of errors', () => {
    expect(names('for (const item of agg?.errors) { use(item); }')).toContain('item');
    expect(names('for (const item of agg?.rows) { use(item); }')).not.toContain('item');
  });

  it('keeps a line continuation inside a string', () => {
    const source = "const a = 'one \\\n two';";
    const masked = dynamicParts(source);
    expect(masked).toContain('\\\n');
    expect(dynamicParts(masked)).toBe(masked);
  });
});
