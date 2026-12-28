import { streamOf } from "@boros/application";
import { TEST_PROJECT, testApplication } from "@boros/application/testing";
import { MAX_STEP_PATH_PATTERN_CHARS, MAX_STEP_PATH_PATTERNS, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { USAGE } from "../../constants.ts";
import { RequestSchema, submit } from "../commands.ts";

const intent = "Sell books in the shop.";
const title = "Add the endpoint";
const script = { actions: [{ kind: "write", path: "packages/api/src/books.ts", content: "books\n" }] };
const paths = ["packages/api/**", "*.sql"];

const FORMS = [
  { form: "instructions", asked: { instructions: "Answer GET /books." }, carried: "Answer GET /books." },
  { form: "a script", asked: { script }, carried: JSON.stringify(script) },
];

function readsStep(step: object): boolean {
  return RequestSchema.safeParse({ intent, steps: [step] }).success;
}

describe.each(FORMS)("a step of a request file that brings $form", ({ asked, carried }) => {
  it("may name the paths it expects to change, and its stream is planned with them", async () => {
    const app = testApplication({});
    const request = RequestSchema.parse({ intent, stream: "books", steps: [{ title, ...asked, paths }] });
    await submit(app, TEST_PROJECT, request);

    const reading = await streamOf(app, TEST_PROJECT, StreamIdSchema.parse("books"));
    expect(reading?.history.map((event) => event.body)).toEqual([
      {
        type: "StreamPlanned",
        intent,
        plan: [{ title, instructions: carried, paths }],
        forecast: { costMicroUsd: 50_000_000, basis: "policy", streams: 0 },
      },
    ]);
  });

  it("is read as a title and instructions alone when it names none", () => {
    const { steps } = RequestSchema.parse({ intent, steps: [{ title, ...asked }] });
    expect(steps).toStrictEqual([{ title, instructions: carried }]);
  });

  it("is refused with a key that is not known, whether or not it names its paths", () => {
    expect(readsStep({ title, ...asked, files: paths })).toBe(false);
    expect(readsStep({ title, ...asked, paths, priority: "high" })).toBe(false);
  });

  it("is held to the limits that the paths of any step have", () => {
    const patterns = (count: number) => Array.from({ length: count }, (_, index) => `src/${index}/**`);
    const names = (named: unknown) => readsStep({ title, ...asked, paths: named });

    expect(names(patterns(MAX_STEP_PATH_PATTERNS))).toBe(true);
    expect(names(patterns(MAX_STEP_PATH_PATTERNS + 1))).toBe(false);
    expect(names(patterns(1))).toBe(true);
    expect(names([])).toBe(false);
    expect(names(["x".repeat(MAX_STEP_PATH_PATTERN_CHARS)])).toBe(true);
    expect(names(["x".repeat(MAX_STEP_PATH_PATTERN_CHARS + 1)])).toBe(false);
    expect(names([""])).toBe(false);
    expect(names("packages/api/**")).toBe(false);
  });
});

describe("the usage text of a request file", () => {
  it("says that a step may name its paths, and that boros counts and lists and refuses nothing", () => {
    expect(USAGE.replace(/\s+/g, " ")).toContain(
      "a step of the request may name in paths the patterns of the files it expects to change: boros counts the files it changed outside them, lists them to the reviewer, and refuses nothing for them",
    );
  });
});
