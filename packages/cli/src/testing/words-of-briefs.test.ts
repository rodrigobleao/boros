import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listAsksOfAgents, WORK_NOT_NAMED } from "./asks-of-agents.ts";
import { type DeclarationWithWords, findWordsBehind } from "./words-of-briefs.ts";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "boros-words-of-briefs-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const SOURCES = "packages/application/src";
const KERNEL_SOURCES = "packages/kernel/src";

function writeSources(sources: Readonly<Record<string, readonly string[]>>, folder = SOURCES): void {
  for (const [name, lines] of Object.entries(sources)) {
    const path = join(root, folder, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${lines.join("\n")}\n`);
  }
}

describe("the words that a brief may say", () => {
  const findWordsOfAsker = () => findWordsBehind(root, `${SOURCES}/ask.ts`);

  it("are those of each declaration that the file that asks reaches, however many files away", () => {
    writeSources({
      "ask.ts": [
        'import { type Brief, briefOf } from "./brief.ts";',
        "export const asked = (brief: Brief) => briefOf(brief);",
      ],
      "brief.ts": ['import { FRAME } from "./frame.ts";', "export const briefOf = () => FRAME;"],
      "frame.ts": ['export const FRAME = "You are here.";', 'export const UNUSED = "Nobody says this.";'],
    });
    expect(findWordsOfAsker()).toEqual([{ path: `${SOURCES}/frame.ts`, name: "FRAME" }]);
  });

  it("are in any text with a letter and a space, however it is quoted, and not in a name or a comment", () => {
    writeSources({
      "ask.ts": [
        "// A comment says this.",
        'const CUT = " [cut]";',
        "const QUOTED = 'a \"word\"';",
        `const listed = (name: string) => \`- \${name}\`;`,
        'const KIND = "RunFailed";',
        'const SPACE = " ";',
      ],
    });
    expect(findWordsOfAsker().map(({ name }) => name)).toEqual(["CUT", "QUOTED", "listed"]);
  });

  it("are also those of a step text that is joined", () => {
    writeSources({ "ask.ts": ["export const asked = (app: App) => app.skills.plan;"] });
    expect(findWordsOfAsker()).toEqual([{ path: "packages/cli/skills/plan.md", name: "asked" }]);
  });

  it("are found in the kernel too, in the file that declares them and not in the one that passes them on", () => {
    writeSources({
      "ask.ts": [
        'import { type Sum, sumOf } from "@boros/kernel";',
        "export const asked = (sum: Sum) => sumOf(sum);",
      ],
    });
    writeSources(
      {
        "index.ts": [
          'export { sumOf, type Sum } from "./work/sum.ts";',
          'export type { Id } from "./id.ts";',
        ],
        "work/sum.ts": [
          'import { UNIT } from "./unit.ts";',
          "export const sumOf = (sum: Sum) => [sum, UNIT];",
        ],
        "work/unit.ts": ['export const UNIT = "in dollars";'],
      },
      KERNEL_SOURCES,
    );
    expect(findWordsOfAsker()).toEqual([{ path: `${KERNEL_SOURCES}/work/unit.ts`, name: "UNIT" }]);
  });

  it("are found behind a file that passes on all that another declares or passes on, and one name of its own", () => {
    writeSources({
      "ask.ts": [
        'import { FRAME, sumOf, UNIT } from "@boros/kernel";',
        "export const asked = () => [FRAME, sumOf, UNIT];",
      ],
    });
    writeSources(
      {
        "index.ts": ['export * from "./work/index.ts";', 'export { FRAME } from "./frame.ts";'],
        "frame.ts": ['export const FRAME = "You are here.";'],
        "work/index.ts": ['export { UNIT } from "./unit.ts";', 'export const sumOf = () => "the sum";'],
        "work/unit.ts": ['export const UNIT = "in dollars";'],
      },
      KERNEL_SOURCES,
    );
    expect(findWordsOfAsker()).toEqual([
      { path: `${KERNEL_SOURCES}/frame.ts`, name: "FRAME" },
      { path: `${KERNEL_SOURCES}/work/index.ts`, name: "sumOf" },
      { path: `${KERNEL_SOURCES}/work/unit.ts`, name: "UNIT" },
    ]);
  });

  it.each([
    ["a list of options read out", "const asked = { kinds: KindSchema.options };"],
    ["the names of a table read out", "const asked = Object.keys(KindSchema);"],
    ["a list that an answer chooses from", "const asked = { enum: KindSchema };"],
    [
      "a list spread into the one that an answer chooses from",
      'const asked = { enum: ["a", ...KindSchema] };',
    ],
    ["a text", `const asked = () => \`One of these: \${KindSchema}\`;`],
    [
      "a text with another inside",
      `const asked = (some: boolean) => \`Say \${some ? \`\${some}\` : KindSchema}.\`;`,
    ],
  ])("are also single words and numbers, when they are put in %s, however many names away", (_what, line) => {
    writeSources({
      "ask.ts": ['import { KindSchema } from "./kind.ts";', line],
      "kind.ts": [
        'import { KINDS, MAX_KINDS } from "./kinds.ts";',
        "export const KindSchema = listOf(KINDS, MAX_KINDS).unwrap();",
      ],
      "kinds.ts": ['export const KINDS = ["rule", "gate"];', "export const MAX_KINDS = 2;"],
    });
    const kinds = ["KINDS", "MAX_KINDS"].map((name) => ({ path: `${SOURCES}/kinds.ts`, name }));
    expect(findWordsOfAsker().filter(({ name }) => name !== "asked")).toEqual(kinds);
  });

  it("are the single words that a function puts in a text, and not the numbers that it reckons with", () => {
    writeSources({
      "ask.ts": [
        'import { countLeft, timesOf } from "./times.ts";',
        `const asked = (count: number) => \`Tried \${timesOf(count)}, with \${countLeft(count)} left.\`;`,
      ],
      "times.ts": [
        "const ONCE = 1;",
        "export function timesOf(count: number): string {",
        '  return count === ONCE ? "once" : "again";',
        "}",
        "export const countLeft = (count: number): number => 3 - count;",
      ],
    });
    expect(findWordsOfAsker().filter(({ name }) => name !== "asked")).toEqual([
      { path: `${SOURCES}/times.ts`, name: "timesOf" },
    ]);
  });

  it("are named once each, also when they are used in another way before a text says them", () => {
    writeSources({
      "ask.ts": [
        'import { FRAME, LIMIT } from "./frame.ts";',
        "const isFrameLong = () => FRAME.length > LIMIT;",
        `const asked = () => \`\${FRAME} At most \${LIMIT}.\`;`,
      ],
      "frame.ts": ['export const FRAME = "You are here.";', "export const LIMIT = 12;"],
    });
    const words = findWordsOfAsker().filter(({ path }) => path.endsWith("frame.ts"));
    expect(words.map(({ name }) => name).sort()).toEqual(["FRAME", "LIMIT"]);
  });

  it("are not a single word or a number put in a name, or only compared", () => {
    writeSources({
      "ask.ts": [
        'import { LIMIT, PREFIX, isLong } from "./names.ts";',
        `const idOf = (round: number) => \`\${PREFIX}\${round - LIMIT}\`;`,
        "export const asked = (name: string) => name.length > LIMIT || isLong(name);",
      ],
      "names.ts": [
        "export const LIMIT = 12;",
        'export const PREFIX = "propose-";',
        "export const isLong = (name: string) => name.length > 3;",
      ],
    });
    expect(findWordsOfAsker().filter(({ name }) => name !== "idOf")).toEqual([]);
  });

  it("are not looked for behind a declaration that is said to tell no agent, and one not reached is named", () => {
    writeSources({
      "ask.ts": ['import { record } from "./record.ts";', "export const asked = () => record();"],
      "record.ts": ['const REFUSED = "It was refused.";', "export const record = () => REFUSED;"],
    });
    const recording = { path: `${SOURCES}/record.ts`, name: "record" };
    const refusal = { path: `${SOURCES}/record.ts`, name: "REFUSED" };
    const findWithStops = (...stops: readonly DeclarationWithWords[]) =>
      findWordsBehind(root, `${SOURCES}/ask.ts`, stops);
    expect(findWithStops()).toEqual([refusal]);
    expect(findWithStops(recording)).toEqual([]);
    expect(() => findWithStops(recording, refusal)).toThrow(
      new Error(`${SOURCES}/ask.ts does not reach REFUSED of ${SOURCES}/record.ts.`),
    );
  });

  it.each([
    [
      "a whole module under one name",
      'import * as told from "./told.ts";',
      `${SOURCES}/ask.ts imports in a way that this reader does not know: * as told`,
    ],
    [
      "a name that it changes",
      'import { FRAME as told } from "./told.ts";',
      `${SOURCES}/ask.ts imports in a way that this reader does not know: { FRAME as told }`,
    ],
    [
      "a name that the other file passes on under another",
      'import { told } from "./told.ts";',
      `${SOURCES}/told.ts imports in a way that this reader does not know: { FRAME as told }`,
    ],
    [
      "a name that the other file does not declare",
      'import { FRAME } from "./frame.ts";',
      `${SOURCES}/frame.ts declares no FRAME.`,
    ],
  ])("cannot be told, and that is said, when a file imports %s", (_what, written, said) => {
    writeSources({
      "ask.ts": [written, "export const asked = () => [told, FRAME];"],
      "told.ts": ['export { FRAME as told } from "./frame.ts";'],
      "frame.ts": ["export const OTHER = 1;"],
    });
    expect(findWordsOfAsker).toThrow(new Error(said));
  });
});

describe("the files that ask an agent for work", () => {
  const listAsks = () => listAsksOfAgents(root, (work) => ["plan", "review"].includes(work));

  it("are those that name a kind of work of an agent, in any folder, and no test", () => {
    writeSources({
      "planning.ts": ['const request = { purpose: "plan" };'],
      "later/review.ts": ['const request = { purpose: "review" };'],
      "gates.ts": ['const round = { purpose: "step" };'],
      "planning.test.ts": ['const request = { purpose: "plan" };'],
      "testing/fakes.ts": ['const request = { purpose: "plan" };'],
    });
    expect(listAsks()).toEqual([
      ["review", `${SOURCES}/later/review.ts`],
      ["plan", `${SOURCES}/planning.ts`],
    ]);
  });

  it.each([
    ["the runtime", "runs/new-work.ts", "const report = await app.runtime.start(request);"],
    [
      "the way that the others ask",
      "runs/new-work.ts",
      'import { clip, reportOf } from "../agent/ask-runtime.ts";',
    ],
    [
      "the way that a run is asked",
      "agent/new-work.ts",
      'import { startRunAndTellOpening } from "./ask-runtime.ts";',
    ],
  ])("are also those that go to %s and do not name the kind", (_what, name, line) => {
    writeSources({
      "agent/ask-runtime.ts": ["const report = await app.runtime.start(asked);"],
      "agent/closing.ts": [
        "const start = (request) => closing.waitUntilClosing(() => runtime.start(request));",
      ],
      "agent/waits-under-pause.ts": [
        "const start = (request) => waitUnlessPaused(() => runtime.start(request));",
      ],
      [name]: [line],
      "runs/words.ts": ['import { clip } from "../agent/ask-runtime.ts";'],
    });
    expect(listAsks()).toEqual([[WORK_NOT_NAMED, `${SOURCES}/${name}`]]);
  });
});
