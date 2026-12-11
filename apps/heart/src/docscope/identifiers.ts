/**
 * The identifiers a change touches (BRAIN-6): setting keys, names of functions, types and constants, flags,
 * environment variables. Only distinctive ones count, so that a doc is found by `scopeCap`, never by `risk`.
 */

/** Past this many, a change is too wide for its identifiers to say which docs describe it. */
const MAX_IDENTIFIERS = 60;

const FILE_NAME =
  /\.(?:[cm]?[jt]sx?|md|mdx|json|ya?ml|toml|css|html|sh|py|rs|go|rb|swift|kt|java|txt|lock|svg|png)$/i;

/**
 * Whether a name is specific enough to find docs by. Prose has hyphenated words ("read-only"), so a kebab-case name
 * only counts when it is written as code (`marked`).
 */
function distinctive(name: string, marked: boolean): boolean {
  if (name.startsWith("--")) return name.length >= 5;
  if (name.length < 5 || FILE_NAME.test(name) || !/^[A-Za-z_]/.test(name)) return false;
  const camel = /[a-z0-9][A-Z]/.test(name);
  const snake = /[A-Za-z0-9]_[A-Za-z0-9]/.test(name);
  const dotted = /^[a-z]\w{2,}(\.\w{3,})+$/.test(name);
  return camel || snake || dotted || (marked && /[a-z0-9]-[a-z0-9]/.test(name));
}

/** A set of names, each dotted key also by its last segment. */
class Names {
  private readonly all = new Set<string>();

  add(name: string, marked = true): void {
    if (!distinctive(name, marked)) return;
    this.all.add(name);
    const last = name.slice(name.lastIndexOf(".") + 1);
    if (last !== name && distinctive(last, marked)) this.all.add(last);
  }

  list(): string[] {
    return [...this.all].slice(0, MAX_IDENTIFIERS);
  }
}

/** The identifiers a card's text names: whatever it writes as code, and the camelCase or dotted names in its prose. */
export function identifiersOfText(text: string): string[] {
  const names = new Names();
  for (const [, code = ""] of text.matchAll(/`([^`\n]+)`/g)) {
    const name = code.trim().replace(/\(\)$/, "");
    if (/^(--)?[A-Za-z_][\w.-]*$/.test(name)) names.add(name);
  }
  const prose = text.replace(/`[^`\n]*`/g, " ");
  for (const [token] of prose.matchAll(/(?<![\w/.-])[A-Za-z_]\w*(\.[A-Za-z_]\w*)*(?![\w/])/g))
    names.add(token, false);
  return names.list();
}

const NOT_BEHAVIOUR = [
  /\.(md|mdx|rst|adoc|txt|lock|snap|svg)$/i,
  /(^|\/)(docs|test|tests|__tests__|fixtures)\//,
  /\.(test|spec|e2e|crash)\.[^/]+$/,
  /(^|\/)(package-lock\.json|pnpm-lock\.yaml|CHANGELOG[^/]*)$/,
];

const CONFIG_FILE = /(\.(ya?ml|toml|ini|json)|(^|\/)\.env[^/]*)$/i;

/** A declaration at the top level of a file, in the common languages. */
const DECLARATION =
  /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:pub\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum|const|let|var|def|fn|func|struct|trait)\s+([A-Za-z_]\w*)/;
/** A method of a class, or a nested function. */
const METHOD =
  /^\s+(?:(?:public|private|protected|static)\s+)*(?:async\s+)?(?:def\s+)?([a-z]\w*)\(.*(\{|:)\s*$/;
/** A key of a schema object (zod and the like): a setting or a field. */
const SCHEMA_KEY = /^\s+([A-Za-z_]\w*):\s*(?:z|v|yup|s)\./;
const CONFIG_KEY = /^(\s*)(?:-\s+)?"?([A-Za-z_][\w.-]*)"?\s*[:=](\s|$)/;
const LITERAL = /["'`]((?:--)?[A-Za-z_][\w.-]*)["'`]/g;
const ENV_VAR = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g;

/** How often each match of a pattern shows on the removed and on the added lines. */
function tally(counts: Map<string, number>, line: string, pattern: RegExp, by: number): void {
  for (const m of line.matchAll(pattern)) {
    const name = m[1] ?? m[0];
    counts.set(name, (counts.get(name) ?? 0) + by);
  }
}

/**
 * The identifiers a unified diff changes: names declared or configured on a removed or added line, and string
 * literals and environment variables that appear more often on one side than on the other. Docs and tests say
 * nothing about behaviour and are skipped. Context lines place a changed config key under its parents.
 */
export function identifiersOfDiff(diff: string): string[] {
  const names = new Names();
  const counts = new Map<string, number>();
  let skip = true;
  let config = false;
  /** The config keys above the current line, by indentation. */
  let parents: Array<{ indent: number; key: string }> = [];
  for (const raw of diff.split("\n")) {
    const file = /^diff --git a\/.+ b\/(.+)$/.exec(raw);
    if (file?.[1]) {
      const path = file[1];
      skip = NOT_BEHAVIOUR.some((p) => p.test(path));
      config = CONFIG_FILE.test(path);
      parents = [];
      continue;
    }
    if (raw.startsWith("@@")) {
      parents = [];
      continue;
    }
    if (skip || raw.startsWith("+++") || raw.startsWith("---")) continue;
    const sign = raw[0];
    const line = raw.slice(1);
    const changed = sign === "+" || sign === "-";
    if (config) {
      const key = CONFIG_KEY.exec(line);
      if (key) {
        const indent = (key[1] ?? "").length;
        const name = key[2] ?? "";
        parents = parents.filter((p) => p.indent < indent);
        if (changed) {
          names.add(name);
          if (parents.length > 0) names.add([...parents.map((p) => p.key), name].join("."));
        }
        parents.push({ indent, key: name });
      }
    }
    if (!changed) continue;
    for (const pattern of [DECLARATION, METHOD, SCHEMA_KEY]) {
      const name = pattern.exec(line)?.[1];
      if (name) names.add(name);
    }
    const by = sign === "+" ? 1 : -1;
    tally(counts, line, LITERAL, by);
    tally(counts, line, ENV_VAR, by);
  }
  for (const [name, count] of counts) if (count !== 0) names.add(name);
  return names.list();
}
