export interface SalesforceRestErrorDetail {
  message: string;
  // GUARD(test: extension/test/salesforce-api.test.ts::tolerates every shape): a missing code would show as undefined
  errorCode: string;
  fields: string[];
}

function toErrorDetail(entry: unknown): SalesforceRestErrorDetail | null {
  if (!entry || typeof entry !== 'object') return null;
  const rec = entry as Record<string, unknown>;
  if (typeof rec.message !== 'string') return null;
  return {
    message: rec.message,
    errorCode: typeof rec.errorCode === 'string' ? rec.errorCode : '',
    fields: Array.isArray(rec.fields) ? rec.fields.filter((f): f is string => typeof f === 'string') : [],
  };
}

export function parseRestErrorDetails(errorText: string): SalesforceRestErrorDetail[] {
  if (!errorText) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(errorText);
  } catch {
    return [];
  }
  const entries = Array.isArray(parsed) ? parsed : [parsed];
  const details: SalesforceRestErrorDetail[] = [];
  for (const entry of entries) {
    const detail = toErrorDetail(entry);
    if (detail) details.push(detail);
  }
  return details;
}

// GUARD(test: extension/test/api-guards.test.ts::recognises a fault when only its code has a prefix): the prefix of fault elements varies
const SOAP_FAULT_PATTERN = /<(?:\w+:)?fault(?:string|code)\b/i;

export function looksLikeSoapFault(errorText: string): boolean {
  return !!errorText && SOAP_FAULT_PATTERN.test(errorText);
}

// GUARD(test: extension/test/sf-session-resolution.test.ts::falls through on a JSON body from an intermediary): gateways answer with a message but no error code
export function isSalesforceErrorBody(errorText: string): boolean {
  return (
    parseRestErrorDetails(errorText).some((d) => d.errorCode !== '') ||
    looksLikeSoapFault(errorText)
  );
}
