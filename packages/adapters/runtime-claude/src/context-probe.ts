import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Options, query } from "@anthropic-ai/claude-agent-sdk";
import { LEAN_PROMPT, LEAN_TOOLS, TOOLS } from "./constants.ts";
import { environmentFor } from "./options.ts";

/**
 * A measurement run by hand: `node src/context-probe.ts`. It asks Claude Code for one word under a
 * few ways of starting a session and prints how many tokens the model read each time, which is
 * what every turn of a run pays before the work itself. It costs a few cents.
 */

/** The width of the column of numbers, so the lines can be compared at a glance. */
const NUMBER_COLUMN_CHARS = 7;

const folder = mkdtempSync(join(tmpdir(), "boros-probe-"));

const ways: Record<string, Partial<Options>> = {
  "the prompt of Claude Code, six tools": {
    systemPrompt: { type: "preset", preset: "claude_code" },
    tools: [...TOOLS],
  },
  "the prompt of Claude Code, four tools": {
    systemPrompt: { type: "preset", preset: "claude_code" },
    tools: [...LEAN_TOOLS],
  },
  "a short prompt, six tools": { systemPrompt: LEAN_PROMPT, tools: [...TOOLS] },
  "a short prompt, four tools": { systemPrompt: LEAN_PROMPT, tools: [...LEAN_TOOLS] },
  "a short prompt, the shell alone": { systemPrompt: LEAN_PROMPT, tools: ["Bash"] },
};

for (const [name, way] of Object.entries(ways)) {
  const session = query({
    prompt: "Reply with the single word: ok",
    options: {
      cwd: folder,
      env: environmentFor(process.env),
      model: "claude-sonnet-5-5",
      effort: "low",
      settingSources: [],
      strictMcpConfig: true,
      permissionMode: "dontAsk",
      maxTurns: 1,
      persistSession: false,
      ...way,
    },
  });
  for await (const message of session) {
    if (message.type !== "result") continue;
    const read = Object.values(message.modelUsage).reduce(
      (total, model) =>
        total + model.inputTokens + model.cacheReadInputTokens + model.cacheCreationInputTokens,
      0,
    );
    process.stdout.write(
      `${String(read).padStart(NUMBER_COLUMN_CHARS)} tokens read in one turn with ${name}\n`,
    );
  }
}
rmSync(folder, { recursive: true, force: true });
