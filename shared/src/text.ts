/** Remove PostgreSQL's unsupported NUL byte and repair malformed UTF-16. */
export function sanitizeDatabaseText(value: string): string {
  let result = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code === 0) continue;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        result += value[i] + value[i + 1];
        i += 1;
      } else {
        result += '\ufffd';
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      result += '\ufffd';
    } else {
      result += value[i];
    }
  }
  return result;
}

/** Error text may be written while an old non-UTF8 cluster is being diagnosed. */
export function safeErrorForDatabase(error: unknown, maxLength = 2000): string {
  const message = error instanceof Error ? error.message : String(error);
  return sanitizeDatabaseText(message)
    .replace(/[^\x20-\x7e\t\r\n]/g, '?')
    .slice(0, maxLength);
}

export function sanitizeDatabaseValue<T>(value: T): T {
  if (typeof value === 'string') return sanitizeDatabaseText(value) as T;
  if (Array.isArray(value)) return value.map((item) => sanitizeDatabaseValue(item)) as T;
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        sanitizeDatabaseText(key),
        sanitizeDatabaseValue(item),
      ])
    ) as T;
  }
  return value;
}
