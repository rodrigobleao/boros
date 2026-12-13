/**
 * `boros inspect [tool] [--key value …]` (boros#1180): runs the head inspector's read-only tools through
 * POST /api/cli/inspect. The tools and their arguments come from the heart, so a tool added later needs no CLI change.
 */

export const INSPECT_USAGE = "boros inspect [tool] [--help] [--key value …] [--project <project>]";

interface ToolInfo {
  name: string;
  description: string;
  arguments: Record<string, ArgSchema>;
}

interface ArgSchema {
  type?: string | string[];
  description?: string;
  enum?: unknown[];
}

/** Sends a body to the inspect endpoint and resolves to its parsed answer; rejects with the heart's reason. */
export type InspectPost = (body: Record<string, unknown>) => Promise<unknown>;

function field(data: unknown, key: string): unknown {
  return typeof data === "object" && data !== null ? Reflect.get(data, key) : undefined;
}

function readTools(data: unknown): ToolInfo[] {
  const tools = field(data, "tools");
  if (!Array.isArray(tools)) throw new Error("the heart's tool list could not be read");
  return tools.flatMap((t: unknown): ToolInfo[] => {
    const name = field(t, "name");
    if (typeof name !== "string") return [];
    const description = field(t, "description");
    const args = field(t, "arguments");
    return [
      {
        name,
        description: typeof description === "string" ? description : "",
        arguments: typeof args === "object" && args !== null ? (args as Record<string, ArgSchema>) : {},
      },
    ];
  });
}

function typeOf(schema: ArgSchema): string {
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  return types.filter((t) => t !== "null")[0] ?? "string";
}

function firstLine(text: string): string {
  return text.split("\n")[0]?.trim() ?? "";
}

function listText(tools: ToolInfo[]): string {
  if (tools.length === 0) return "The heart has no inspector tools.";
  const width = Math.max(...tools.map((t) => t.name.length));
  const rows = tools.map((t) => `  ${t.name.padEnd(width)}  ${firstLine(t.description)}`);
  return [
    `Inspector tools (${INSPECT_USAGE}):`,
    ...rows,
    "",
    "boros inspect <tool> --help lists a tool's arguments",
  ].join("\n");
}

function helpText(tool: ToolInfo): string {
  const lines = [
    `${tool.name}: ${tool.description}`,
    "",
    `usage: boros inspect ${tool.name} [--key value …]`,
  ];
  const entries = Object.entries(tool.arguments);
  if (entries.length === 0) lines.push("", "This tool takes no arguments.");
  else {
    lines.push("", "Arguments:");
    for (const [key, schema] of entries) {
      const type = Array.isArray(schema.enum) ? schema.enum.map(String).join("|") : typeOf(schema);
      const about = schema.description ? `  ${firstLine(schema.description)}` : "";
      lines.push(`  --${key} <${type}>${about}`);
    }
  }
  return lines.join("\n");
}

/** A flag value read as the type its schema says: a number, a boolean, JSON for an object or array, else text. */
function coerce(key: string, raw: string, schema: ArgSchema | undefined): unknown {
  const type = schema ? typeOf(schema) : "string";
  if (type === "number" || type === "integer") {
    const n = Number(raw);
    if (raw.trim() === "" || Number.isNaN(n)) throw new Error(`--${key} takes a number, not "${raw}"`);
    return n;
  }
  if (type === "boolean") {
    if (raw === "true" || raw === "false") return raw === "true";
    throw new Error(`--${key} takes true or false, not "${raw}"`);
  }
  if (type === "array" || type === "object") {
    try {
      return JSON.parse(raw);
    } catch {
      throw new Error(`--${key} takes JSON (a ${type}), not "${raw}"`);
    }
  }
  return raw;
}

interface Flag {
  key: string;
  value: string | null;
}

function parseFlags(words: string[]): Flag[] {
  const flags: Flag[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i] ?? "";
    if (!word.startsWith("--") || word.length < 3)
      throw new Error(`unexpected "${word}": arguments are --key value`);
    const eq = word.indexOf("=");
    if (eq > 0) {
      flags.push({ key: word.slice(2, eq), value: word.slice(eq + 1) });
      continue;
    }
    const next = words[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags.push({ key: word.slice(2), value: next });
      i++;
    } else flags.push({ key: word.slice(2), value: null });
  }
  return flags;
}

function quote(word: string): string {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
}

/** The page's own note: `cursor "1234"` names the next page of the same call. */
const NEXT_CURSOR = /Call again with the same input and cursor "([^"]+)"/;

/** Runs `boros inspect …` (the words after `inspect`); resolves to what to print. */
export async function runInspect(argv: string[], post: InspectPost): Promise<string> {
  const [tool, ...words] = argv;
  if (!tool || tool === "--help" || tool === "-h") return listText(readTools(await post({})));
  const tools = readTools(await post({}));
  const info = tools.find((t) => t.name === tool);
  if (words.includes("--help") || words.includes("-h")) {
    if (!info) throw new Error(`unknown inspector tool: ${tool}\n\n${listText(tools)}`);
    return helpText(info);
  }
  const flags = parseFlags(words);
  const args: Record<string, unknown> = {};
  let project: string | null = null;
  for (const { key, value } of flags) {
    const schema = info?.arguments[key];
    if (key === "project" && !schema) {
      if (value === null) throw new Error("--project needs a project");
      project = value;
      continue;
    }
    if (info && !schema) {
      throw new Error(
        `${tool} has no argument --${key}${
          Object.keys(info.arguments).length > 0
            ? ` (it takes ${Object.keys(info.arguments)
                .map((k) => `--${k}`)
                .join(", ")})`
            : ""
        }`,
      );
    }
    if (value !== null) args[key] = coerce(key, value, schema);
    else if (schema && typeOf(schema) === "boolean") args[key] = true;
    else throw new Error(`--${key} needs a value`);
  }
  const data = await post({ tool, args, ...(project ? { project } : {}) });
  const output = field(data, "output");
  if (typeof output !== "string") throw new Error("the heart's answer could not be read");
  const cursor = NEXT_CURSOR.exec(output)?.[1];
  if (!cursor) return output;
  const kept: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i] ?? "";
    if (word === "--cursor") {
      if (words[i + 1] !== undefined && !words[i + 1]?.startsWith("--")) i++;
    } else if (!word.startsWith("--cursor=")) kept.push(word);
  }
  const next = ["boros", "inspect", tool, ...kept, "--cursor", cursor].map(quote).join(" ");
  return `${output}\n\nNext page: ${next}`;
}
