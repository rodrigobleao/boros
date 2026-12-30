/**
 * Whether a path matches a pattern, with the wildcards that people already know from ignore files:
 * `*` is any run of characters inside one folder name, `?` is one such character, and `**` is any
 * number of folders. A pattern with no slash matches a file of that name in any folder.
 */

const SPECIAL = /[.+^${}()|[\]\\]/g;

const EXPRESSION_OF_EACH_WILDCARD: readonly (readonly [wildcard: string, expression: string])[] = [
  ["**/", "(?:.*/)?"],
  ["**", ".*"],
  ["*", "[^/]*"],
  ["?", "[^/]"],
];

function translateWildcards(pattern: string, [first, ...others] = EXPRESSION_OF_EACH_WILDCARD): string {
  if (first === undefined) return pattern.replace(SPECIAL, "\\$&");
  const [wildcard, expression] = first;
  return pattern
    .split(wildcard)
    .map((between) => translateWildcards(between, others))
    .join(expression);
}

function toExpression(pattern: string): RegExp {
  const anywhere = pattern.includes("/") ? pattern : `**/${pattern}`;
  return new RegExp(`^${translateWildcards(anywhere)}$`, "s");
}

export function matchesGlob(pattern: string, path: string): boolean {
  return toExpression(pattern).test(path);
}

export function matchesAny(patterns: readonly string[], path: string): boolean {
  return patterns.some((pattern) => matchesGlob(pattern, path));
}
