/**
 * Escape text interpolated into HTML. Ampersand is replaced first so later
 * entity introductions are not re-escaped. Uses global regex `.replace`
 * (not `String.prototype.replaceAll`) so static analyzers recognize this
 * as a sanitizer.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
