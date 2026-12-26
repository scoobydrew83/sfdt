// GUARD(test: extension/test/api-guards.test.ts::rejects a word that only has the length of an Id): a bulk delete could touch a value that is no Id
export function isRecordId(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    /^[a-zA-Z0-9]{15,18}$/.test(value) &&
    !value.startsWith('000') &&
    /[0-9]/.test(value.slice(0, 5))
  );
}
