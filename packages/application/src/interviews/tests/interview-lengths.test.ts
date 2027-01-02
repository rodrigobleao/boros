import { describe, expect, it } from "vitest";
import { MAX_INTERVIEW_COMMAND_CHARS } from "../../rounds/interview-brief.ts";
import { INTERVIEW, interviewToAsk } from "../../testing/asked-interviews.ts";
import { TEST_PROJECT } from "../../testing/fakes.ts";
import { answerInterview } from "../interview.ts";

describe("the length of a command", () => {
  it("is 40,000 characters at most, and a command that long is asked about whole", async () => {
    expect(MAX_INTERVIEW_COMMAND_CHARS).toBe(40_000);
    const { ask, asked } = interviewToAsk();
    const command = "x".repeat(40_000);
    expect(await ask(command)).toMatchObject({ kind: "answered", answer: { commandAsTyped: command } });
    expect(asked()[0]?.instructions).toBe(command);
  });

  it.each([
    [
      "one character over the limit",
      "x".repeat(40_001),
      "The command has 40001 characters, and the most is 40000. A command is never cut, so nothing was asked.",
    ],
    [
      "nothing in it",
      "",
      "The command has 0 characters and says nothing that can be read, and the most is 40000. Nothing was asked.",
    ],
    [
      "blank space alone",
      " \n\t\u00a0",
      "The command has 4 characters and says nothing that can be read, and the most is 40000. Nothing was asked.",
    ],
    [
      "a character that nobody can see",
      "\u200b",
      "The command has 1 character and says nothing that can be read, and the most is 40000. Nothing was asked.",
    ],
  ])("refuses a command with %s before the remote is read and before any run", async (_, command, why) => {
    const { ask, asked, kept, trunkReads, filesRead } = interviewToAsk();
    expect(await ask(command)).toEqual({ kind: "unanswered", why });
    expect(trunkReads()).toBe(0);
    expect(filesRead).toEqual([]);
    expect(asked()).toEqual([]);
    expect(await kept()).toEqual({ kind: "none" });
  });

  it("leaves no room for a text of its own that is too long, and the reason says so before any run", async () => {
    const { app, asked } = interviewToAsk();
    const tooLong = { ...app, skills: { ...app.skills, interview: "y".repeat(100_000) } };
    const outcome = await answerInterview(tooLong, TEST_PROJECT, {
      kind: "command",
      interview: INTERVIEW,
      command: "Sell.",
    });
    expect(outcome).toEqual({
      kind: "unanswered",
      why: expect.stringMatching(
        /^The interview ended without the answer that was asked\. What its run has to be told is 10\d{4} characters long, and the most is 100000\.$/,
      ),
    });
    expect(asked()).toEqual([]);
  });
});
