import { join } from "node:path";
import { z } from "zod";
import { localProbe } from "./probe";
import { defineTool } from "./types";

/** The heart's output files, as launchd writes them into the heart's log folder (cli/install.ts). */
const LOG_FILES = { heart: "heart.log", error: "heart.err.log" } as const;

/** How much of a log's end is read: enough for the longest tail asked, bounded so a huge log never loads whole. */
const READ_BYTES = 4 * 1024 * 1024;

const inspectLogs = defineTool({
  name: "inspect_logs",
  description:
    "Show the end of the heart's own log (heart: its output; error: its error output), secrets masked: the last lines, optionally only those containing a text.",
  input: {
    log: z.enum(["heart", "error"]).default("heart").describe("Which log: heart (default) or error."),
    lines: z
      .number()
      .int()
      .min(1)
      .max(2000)
      .default(100)
      .describe("How many lines from the end (default 100, at most 2000)."),
    contains: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe("Only lines containing this text (case-insensitive)."),
  },
  async run(ctx, input) {
    const file = join(ctx.paths.heartLogs, LOG_FILES[input.log]);
    const text = await (ctx.machine ?? localProbe).tail(file, READ_BYTES);
    if (text === null) return `No ${input.log} log at ${file}.`;
    let all = text.split("\n");
    // A read cut into a log keeps only whole lines; a file's last newline leaves an empty line out.
    if (Buffer.byteLength(text) >= READ_BYTES) all = all.slice(1);
    if (all.at(-1) === "") all.pop();
    const needle = input.contains?.toLowerCase();
    const matching = needle ? all.filter((l) => l.toLowerCase().includes(needle)) : all;
    const shown = matching.slice(-input.lines);
    const what = needle ? ` containing "${input.contains}"` : "";
    if (shown.length === 0) return `No line${what} in the end of ${file}.`;
    return [`Last ${shown.length} line(s)${what} of ${file}:`, ...shown].join("\n");
  },
});

export const logTools = [inspectLogs];
