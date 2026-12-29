import { describe, expect, it } from "vitest";
import { MIN_QUOTE_CHARS } from "../../shared/text.ts";
import {
  DISK_FULL,
  finding,
  HOUR_MS,
  parkedStream,
  projectToRead,
  SINCE_READ,
} from "../../testing/daily-readings.ts";
import {
  holdsPartOfPrintedKey,
  MARK_OF_PRINTED_KEY,
  TEXT_WITH_KEY,
  TEXT_WITH_MARK,
  writeTextsWithKeyAtCut,
} from "../../testing/printed-keys.ts";
import { historyToldBy } from "../../testing/signals.ts";
import { opened } from "../../testing/stored.ts";
import { MAX_COMMIT_NAMED_CHARS, MAX_TEXT_OF_FINDING_CHARS } from "../reading-findings.ts";

const AWAY = "The remote of the project is away.";
const MEND = "Give the disk more room before a workspace is made.";
const COMMIT = "c".repeat(40);

const LOG = [
  parkedStream("books"),
  parkedStream("maps", SINCE_READ + 2 * HOUR_MS, AWAY),
  historyToldBy("mend", [[SINCE_READ, { ...opened, intent: MEND }]]),
];

async function readingOf(findings: readonly unknown[], unexplained: readonly string[] = []) {
  const { app, read, looks } = await projectToRead(LOG);
  app.world.onPropose = () => ({ findings, unexplained });
  const { problems } = await read();
  const [look] = await looks();
  if (look?.reading?.kind !== "read") throw new Error("The days were not read.");
  return { problems, reading: look.reading };
}

const dropped = (why: string, said = "A stream was parked.") => [
  `The finding "${said}" was dropped: ${why}.`,
];
const NOT_THERE = "its quote is not in the history of a stream that its signals name";
const TOO_SHORT = `its quote is shorter than ${MIN_QUOTE_CHARS} characters`;

describe("a finding that is dropped", () => {
  it.each([
    ["names no signal", { signals: [] }, "it names no signal that was told"],
    ["names a signal that was not told", { signals: ["S3", "1"] }, "it names no signal that was told"],
    ["quotes nothing", { quote: "" }, TOO_SHORT],
    ["quotes less than a quote is", { quote: DISK_FULL.slice(0, MIN_QUOTE_CHARS - 1) }, TOO_SHORT],
    ["quotes little with many spaces", { quote: `The${" ".repeat(MIN_QUOTE_CHARS)}disk` }, TOO_SHORT],
    ["quotes what nobody said", { quote: "The disk of the machine is empty." }, NOT_THERE],
    ["quotes the stream of another signal", { quote: AWAY }, NOT_THERE],
    ["quotes a request that only the list of streams tells", { quote: MEND }, NOT_THERE],
    ["quotes the request of its own stream", { quote: "Sell the books" }, NOT_THERE],
  ])("%s: it is not recorded, and is told with why", async (_what, told, why) => {
    const { problems, reading } = await readingOf([finding(told)]);
    expect(problems).toEqual(dropped(why));
    expect(reading.findings).toEqual([]);
  });

  it("is told by its first words, on one line, and drops no other", async () => {
    const happened = `It\nstopped. ${"x".repeat(200)}`;
    const { problems, reading } = await readingOf([finding({ happened, signals: [] }), finding()]);
    expect(problems).toEqual(
      dropped("it names no signal that was told", `It stopped. ${"x".repeat(102)} [cut]`),
    );
    expect(reading.findings).toHaveLength(1);
  });

  it("is the fourth that holds, and one that does not hold takes the place of none", async () => {
    const named = (happened: string, told: object = {}) => finding({ happened, ...told });
    const { problems, reading } = await readingOf([
      named("The first."),
      named("The second.", { signals: [] }),
      named("The third."),
      named("The fourth."),
      named("The fifth."),
    ]);
    expect(reading.findings.map(({ happened }) => happened)).toEqual([
      "The first.",
      "The third.",
      "The fourth.",
    ]);
    expect(problems).toEqual([
      ...dropped("it names no signal that was told", "The second."),
      'The finding "The fifth." was left out: a reading keeps 3 at most.',
    ]);
  });
});

describe("a finding that holds", () => {
  it("rests on every signal it names that was told, once each, and names the streams of them all", async () => {
    const { problems, reading } = await readingOf([
      finding({ signals: ["S2", "S9", "S1", "S2"], quote: AWAY }),
    ]);
    expect(problems).toEqual([]);
    expect(reading.signals.map(({ streams }) => streams.named)).toEqual([["books"], ["maps"]]);
    expect(reading.findings).toMatchObject([{ streams: ["books", "maps"], signals: reading.signals }]);
  });

  it("may quote with other spaces, and as little as a quote may be", async () => {
    const quotes = ["The disk of\n  the machine is full.", DISK_FULL.slice(-MIN_QUOTE_CHARS)];
    const { reading } = await readingOf(quotes.map((quote) => finding({ quote })));
    expect(reading.findings.map(({ quote }) => quote)).toEqual(quotes);
  });

  it.each([
    ["a stream of the list", { kind: "stream", stream: "mend" }],
    ["a commit", { kind: "commit", commit: COMMIT }],
  ])("loses its proposal when something mends it already: %s", async (_what, mended) => {
    const { problems, reading } = await readingOf([finding({ mended })]);
    expect(problems).toEqual([]);
    expect(reading.findings[0]?.mended).toEqual(mended);
    expect(reading.findings[0]).not.toHaveProperty("proposal");
  });

  it("is mended by nothing when it names a stream that is not in the list, and keeps its proposal", async () => {
    const { reading } = await readingOf([finding({ mended: { kind: "stream", stream: "mending" } })]);
    expect(reading.findings).toMatchObject([
      { mended: { kind: "none" }, proposal: { change: "The disk has room.", size: "small" } },
    ]);
  });

  it("may have no proposal", async () => {
    const { proposal: _none, ...without } = finding();
    const { reading } = await readingOf([without]);
    expect(reading.findings).toHaveLength(1);
    expect(reading.findings[0]).not.toHaveProperty("proposal");
  });

  it("has each of its texts cut to the length that one may have", async () => {
    const long = "x".repeat(MAX_TEXT_OF_FINDING_CHARS + 1);
    const cut = `${"x".repeat(MAX_TEXT_OF_FINDING_CHARS - " [cut]".length)} [cut]`;
    const quote = `The disk of ${" ".repeat(MAX_TEXT_OF_FINDING_CHARS)}the machine`;
    const texts = { happened: long, quote, cause: long, mayBeWrong: long };
    const proposal = { change: long, size: "large", number: long };
    const mended = { kind: "commit", commit: "c".repeat(MAX_COMMIT_NAMED_CHARS + 1) };
    const { reading } = await readingOf([finding({ ...texts, proposal }), finding({ mended })]);
    expect(reading.findings).toMatchObject([
      {
        happened: cut,
        quote: `${quote.slice(0, MAX_TEXT_OF_FINDING_CHARS - " [cut]".length)} [cut]`,
        cause: cut,
        mayBeWrong: cut,
        proposal: { change: cut, size: "large", number: cut },
      },
      { mended: { commit: `${"c".repeat(MAX_COMMIT_NAMED_CHARS - " [cut]".length)} [cut]` } },
    ]);
  });
});

describe("a finding whose words hold a key", () => {
  const withWords = (words: string) => {
    const proposal = { change: words, size: "small", number: words };
    return finding({ happened: words, cause: words, mayBeWrong: words, proposal });
  };

  it("is recorded with a mark in place of each line that holds it", async () => {
    const { reading } = await readingOf([withWords(TEXT_WITH_KEY)]);
    expect(reading.findings).toMatchObject([
      {
        happened: TEXT_WITH_MARK,
        cause: TEXT_WITH_MARK,
        mayBeWrong: TEXT_WITH_MARK,
        proposal: { change: TEXT_WITH_MARK, number: TEXT_WITH_MARK },
      },
    ]);
    expect(holdsPartOfPrintedKey(JSON.stringify(reading))).toBe(false);
  });

  it("is recorded with no part of a key that is where its words are cut", async () => {
    for (const words of writeTextsWithKeyAtCut(MAX_TEXT_OF_FINDING_CHARS)) {
      const { reading } = await readingOf([withWords(words)]);
      expect(reading.findings[0]?.cause).toContain(MARK_OF_PRINTED_KEY);
      expect(holdsPartOfPrintedKey(JSON.stringify(reading))).toBe(false);
    }
  });
});

describe("the signals that a reader could not explain", () => {
  it("are recorded whole, and a number that was not told names none", async () => {
    const { problems, reading } = await readingOf([finding()], ["S2", "S7"]);
    expect(problems).toEqual([]);
    expect(reading.unexplained).toEqual([reading.signals[1]]);
  });
});
