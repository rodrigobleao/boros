/**
 * Whether a path matches a pattern, with the wildcards that people already know from ignore files:
 * `*` is any run of characters inside one folder name, `?` is one such character, and `**` is any
 * number of folders. A pattern with no slash matches a file of that name in any folder.
 */

const SPECIAL = /[.+^${}()|[\]\\]/g;

function toExpression(pattern: string): RegExp {
  const anywhere = pattern.includes("/") ? pattern : `**/${pattern}`;
  const body = anywhere
    .replace(SPECIAL, "\\$&")
    .replaceAll("**/", "\u0000")
    .replaceAll("**", "\u0001")
    .replaceAll("*", "[^/]*")
    .replaceAll("?", "[^/]")
    .replaceAll("\u0000", "(?:.*/)?")
    .replaceAll("\u0001", ".*");
  return new RegExp(`^${body}$`);
}

export function matchesGlob(pattern: string, path: string): boolean {
  return toExpression(pattern).test(path);
}

export function matchesAny(patterns: readonly string[], path: string): boolean {
  return patterns.some((pattern) => matchesGlob(pattern, path));
}
