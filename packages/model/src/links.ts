/**
 * The `href` a link with this target may be rendered with, or `undefined`
 * when the target must not be live. Only `http`, `https`, `mailto`, `tel`
 * and `ftp` URLs and `#anchor` links inside the document are live.
 *
 * A browser reads a target without its tabs and newlines, without leading
 * or trailing control characters and spaces, and without regard to the
 * case of its scheme, so the target is judged the same way. It is returned
 * as it was, so the page never gets a target other than the file's.
 */
export function safeLinkTarget(target: string | null | undefined): string | undefined {
  if (typeof target !== "string" || !target) return undefined;
  // Only the start is judged. A pattern for the end would take quadratic time on many spaces.
  const seen = target.replace(/[\t\n\r]/g, "").replace(/^[\u0000-\u0020]+/, "");
  return /^(?:https?|mailto|tel|ftp):/i.test(seen) || seen.startsWith("#") ? target : undefined;
}
