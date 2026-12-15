/**
 * JSON.parse that keeps very large integers (>= 16 digits, e.g. Shopify IDs above 2^53)
 * as strings instead of silently rounding them.
 */
export function parseJsonSafe(text) {
  const quoted = text.replace(/(:\s*)(-?\d{16,})(?=\s*[,}\]])/g, '$1"$2"');
  return JSON.parse(quoted);
}
