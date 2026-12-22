// A stand-in for the Codex command line, for the tests of this adapter. It prints the events that
// the real one prints, in the shapes seen on its output, and behaves as the variable FAKE_CODEX says.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const behavior = process.env["FAKE_CODEX"] ?? "done";
const resumed = args[1] === "resume" ? args[2] : undefined;
const answerFile = args[args.indexOf("-o") + 1] ?? "";
const schemaFile = args[args.indexOf("--output-schema") + 1] ?? "";
const prompt = readFileSync(0, "utf8");
const say = (event: object) => process.stdout.write(`${JSON.stringify(event)}\n`);

const callLog = process.env["FAKE_CODEX_LOG"];
if (callLog) {
  const schema = JSON.parse(readFileSync(schemaFile, "utf8"));
  appendFileSync(callLog, `${JSON.stringify({ args, prompt, cwd: process.cwd(), schema })}\n`);
}

const LIMIT =
  "You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at Dec 26th, 2026 10:50 PM.";

if (resumed !== undefined && behavior === "lost-session") {
  say({ type: "error", message: `No session found with id ${resumed}` });
  process.exit(1);
}

say({ type: "thread.started", thread_id: resumed ?? "01a29aca-7afe-7ea2-97be-53bae4e84d81" });
say({ type: "turn.started" });

if (behavior === "limit") {
  say({ type: "error", message: LIMIT });
  say({ type: "turn.failed", error: { message: LIMIT } });
  process.exit(1);
}

if (behavior === "hang") {
  process.on("SIGINT", () => {
    say({
      type: "turn.completed",
      usage: { input_tokens: 900, cached_input_tokens: 400, output_tokens: 30 },
    });
    process.exit(130);
  });
  // Says that it can now be interrupted, for a test that must not interrupt it before.
  if (callLog) writeFileSync(`${callLog}.ready`, "");
  setTimeout(() => {}, 60_000);
} else {
  const verdict =
    behavior === "blocked"
      ? { status: "blocked", summary: "The schema file is missing." }
      : { status: "done", summary: "Added the model and its test." };
  say({
    type: "item.completed",
    item: { id: "item_0", type: "command_execution", command: "ls", exit_code: 0 },
  });
  const text = behavior === "prose" ? "I think it is done." : JSON.stringify(verdict);
  say({ type: "item.completed", item: { id: "item_1", type: "agent_message", text } });
  say({
    type: "turn.completed",
    usage: { input_tokens: 12_000, cached_input_tokens: 9_000, output_tokens: 700 },
  });
  if (behavior !== "no-answer-file" && behavior !== "prose")
    writeFileSync(answerFile, JSON.stringify(verdict));
}
