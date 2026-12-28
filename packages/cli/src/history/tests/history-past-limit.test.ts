import { describe, expect, it } from "vitest";
import { listed, USAGE } from "../../testing/stored-events.ts";
import { historyLines } from "../history.ts";

const WHEN = "2023-11-14T22:14:20.000Z";
const BASE = "89abcdef0123456789abcdef0123456789abcdef";
const WHY = "The run passed its\nlimit of 60 minutes.";
const AN_HOUR = { ...USAGE, durationMs: 3_600_000 };
const MOSTLY_COMMANDS = { ...AN_HOUR, commandsMs: 2_345_000 };
const MOSTLY_MODEL = { ...AN_HOUR, commandsMs: 1_260_000 };

const past = { type: "RunPastLimit", step: 1, attempt: 2, why: WHY };
const feedback = { kind: "past_limit", why: WHY, timeWentTo: "commands" };

describe("a run that passed its time limit, in the history of a stream", () => {
  it.each([
    [
      "that most of its time went to commands and waiting, and how much of it",
      { ...past, usage: MOSTLY_COMMANDS, timeWentTo: "commands", base: BASE },
      "run passed its time limit, step 2, attempt 2, base 89abcdef01, most of its time went to commands and waiting (39m 5s of 60m 0s): The run passed its limit of 60 minutes.  (consumed 2.0k tokens, $0.12, 60m 0s)",
    ],
    [
      "that most of its time went to commands and waiting, when nothing says how much",
      { ...past, usage: AN_HOUR, timeWentTo: "commands" },
      "run passed its time limit, step 2, attempt 2, most of its time went to commands and waiting: The run passed its limit of 60 minutes.  (consumed 2.0k tokens, $0.12, 60m 0s)",
    ],
    [
      "that most of its time went to the model",
      { ...past, usage: MOSTLY_MODEL, timeWentTo: "model" },
      "run passed its time limit, step 2, attempt 2, most of its time went to the model: The run passed its limit of 60 minutes.  (consumed 2.0k tokens, $0.12, 60m 0s)",
    ],
    [
      "that where its time went is not known",
      { ...past, usage: AN_HOUR, timeWentTo: "not_known" },
      "run passed its time limit, step 2, attempt 2, where its time went is not known: The run passed its limit of 60 minutes.  (consumed 2.0k tokens, $0.12, 60m 0s)",
    ],
    [
      "that the step goes on after it, with the same attempt",
      { type: "StepRetryGranted", step: 1, attempt: 2, feedback },
      "retry granted, step 2, attempt 2, after a run that passed its time limit",
    ],
    [
      "that what is left is planned again after it",
      { type: "ReplanningStarted", step: 1, feedback, route: { runtime: "claude" } },
      "planning again from step 2, after a run that passed its time limit, by claude",
    ],
  ])("says %s", (_, body, line) => {
    expect(historyLines(listed([body]))).toEqual([`${WHEN}  ${line}`]);
  });
});
