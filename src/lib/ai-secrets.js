const MIN_SECRET_CHARS = 4;
const MIN_SECRET_WORD_CHARS = 8;

function configuredSecrets({ apiKey, headers, headersEnv }) {
  const values = [apiKey, ...Object.values(headers ?? {}), ...Object.values(headersEnv ?? {}).map((name) => process.env[name])]
    .filter(Boolean)
    .map((value) => String(value).trim());
  const words = values.flatMap((value) => value.split(/\s+/)).filter((word) => word.length >= MIN_SECRET_WORD_CHARS);
  const spellings = [...values, ...words].flatMap((value) => [value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value.toWellFormed())]);
  return [...new Set(spellings)].filter((value) => value.length >= MIN_SECRET_CHARS).sort((a, b) => b.length - a.length);
}

export function hideHttpSecrets(text, httpCfg) {
  let safe = String(text ?? '');
  for (const secret of configuredSecrets(httpCfg)) safe = safe.replaceAll(secret, '[REDACTED]');
  return safe.replace(/:\/\/[^\s/@]+@/g, '://[REDACTED]@');
}
