/** Documents of a spec folder that task lines cite; a bare mention is not a file the task writes. */
const SPEC_DOCUMENTS = new Set([
  "spec.md",
  "plan.md",
  "tasks.md",
  "data-model.md",
  "research.md",
  "quickstart.md",
]);

const FILE_EXTENSION =
  /\.(astro|c|cfg|cjs|conf|cpp|cs|css|go|gradle|graphql|h|html|ini|java|js|json|jsx|kt|lock|md|mdx|mjs|php|prisma|proto|py|rb|rs|scss|sh|sql|svelte|swift|tf|toml|ts|tsx|txt|vue|xml|yaml|yml)$/;
const BARE_FILE =
  /^(Dockerfile|Makefile|Gemfile|Procfile|\.(gitignore|dockerignore|editorconfig|nvmrc|env\.example))$/;
const PATH_CHARACTERS = /^[\w.@+\-[\](){}*/]+$/;

/**
 * The paths a task description names, as written. Prose also has slashes ("authentication/authorization", "POST
 * /albums"), so a word is a path only when it looks like a file, a directory or a glob, is in backticks, or
 * follows "in", "into" or "under".
 */
export function namedPaths(description: string): string[] {
  const words = description.split(/[\s,;]+/).filter(Boolean);
  return words.flatMap((word, i) => {
    const quoted = word.includes("`");
    const path = trimPunctuation(word.replaceAll("`", "")).replace(/^\.\//, "");
    const introduced = /^(in|into|under)$/i.test(words[i - 1] ?? "");
    return isPath(path, quoted, introduced) ? [path] : [];
  });
}

function isPath(word: string, quoted: boolean, introduced: boolean): boolean {
  if (!PATH_CHARACTERS.test(word) || word.startsWith("/")) return false;
  const name = word.slice(word.lastIndexOf("/") + 1);
  const file = FILE_EXTENSION.test(name) || BARE_FILE.test(name);
  if (!word.includes("/")) {
    // "Node.js" and its like are products, not files.
    const product = !quoted && /^[A-Z][a-z]+\.js$/.test(word);
    return file && !product && !SPEC_DOCUMENTS.has(word);
  }
  if (file || quoted || word.endsWith("/") || word.includes("*")) return true;
  // All capitals is an abbreviation ("CI/CD", "I/O").
  return introduced && /[a-z]/.test(word);
}

/** Drops sentence punctuation and unmatched parentheses, keeping route folders like "(auth)/page.tsx". */
function trimPunctuation(word: string): string {
  const count = (text: string, char: string): number => text.split(char).length - 1;
  let out = word;
  for (;;) {
    const before = out;
    out = out.replace(/^["']+|["'.:!?]+$/g, "");
    if (out.startsWith("(") && count(out, "(") > count(out, ")")) out = out.slice(1);
    if (out.endsWith(")") && count(out, ")") > count(out, "(")) out = out.slice(0, -1);
    if (out.startsWith("(") && out.endsWith(")") && !out.includes("/")) out = out.slice(1, -1);
    if (out === before) return out;
  }
}
