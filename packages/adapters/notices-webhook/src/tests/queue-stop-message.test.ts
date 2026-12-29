import { type QueueStopNotice, QueueStopNoticeSchema } from "@boros/application";
import { QUEUE_STOP_NOTICE } from "@boros/application/testing";
import { describe, expect, it } from "vitest";
import { MAX_QUOTE_IN_CHAT_CHARS, writeQueueStopForChat } from "../queue-stop-message.ts";

const FIRST_LINE =
  "The queue of the project shop of acme has been stopped since 2025-12-17T19:33:20.000Z: the command `install` could not run for two streams in a row. What needs it waits, and goes on by itself when a rehearsal of the trunk passes.";

function noticeSaying(firstLines: string, answer: string): QueueStopNotice {
  const [books, maps] = QUEUE_STOP_NOTICE.streams;
  const lastRun = { kind: "answered", answer };
  return QueueStopNoticeSchema.parse({
    ...QUEUE_STOP_NOTICE,
    firstLines,
    streams: [{ ...books, lastRun }, maps],
  });
}

describe("the chat message of a stopped queue, word for word", () => {
  it("says since when, the command, its first lines, what the last run of each stream answered, and its id at the end", () => {
    expect(writeQueueStopForChat(QUEUE_STOP_NOTICE)).toBe(
      [
        FIRST_LINE,
        "The first lines that came of the command:",
        "`ended by a signal, with exit code 134`",
        "`Aborted`",
        "The last run of the stream books answered: `The model of a book is in place.`",
        "No run of the stream maps had started.",
        "Notice stop-1.",
      ].join("\n"),
    );
  });

  it("says that nothing came when the command, or the run, wrote nothing that is seen", () => {
    expect(writeQueueStopForChat(noticeSaying(" \n\n", ""))).toBe(
      [
        FIRST_LINE,
        "The first lines that came of the command:",
        "nothing",
        "The last run of the stream books answered: nothing",
        "No run of the stream maps had started.",
        "Notice stop-1.",
      ].join("\n"),
    );
  });

  it("calls nobody and makes no link, whatever the command and the run wrote", () => {
    const text = writeQueueStopForChat(
      noticeSaying("<!channel> see\n\n<https://elsewhere.example|the log>", "Done `now`,\nask <@U123> `"),
    );
    expect(text.split("\n").slice(2, 5)).toEqual([
      "`‹!channel› see`",
      "`‹https://elsewhere.example|the log›`",
      "The last run of the stream books answered: `Done 'now', ask ‹@U123› '`",
    ]);
  });

  it("cuts each line and each answer that is longer than a quote may be, with a mark, and no other", () => {
    const whole = "x".repeat(MAX_QUOTE_IN_CHAT_CHARS);
    const cut = `${"x".repeat(MAX_QUOTE_IN_CHAT_CHARS - " [cut]".length)} [cut]`;
    const text = writeQueueStopForChat(noticeSaying(`${whole}\n${whole}x`, `${whole}x`));
    expect(text.split("\n").slice(2, 5)).toEqual([
      `\`${whole}\``,
      `\`${cut}\``,
      `The last run of the stream books answered: \`${cut}\``,
    ]);
  });
});
