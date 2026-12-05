import type { ChatMessage } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { parseQuestions, withQuestions } from "./protocol";

const question = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  text: `What about ${id}?`,
  options: [{ label: "A", detail: "the first" }, { label: "B" }],
  recommended: 1,
  reason: "It is simpler.",
  ...extra,
});
const group = (extra: Record<string, unknown> = {}) => ({
  title: "Storage",
  questions: [question("db"), question("cache", { recommended: 0 })],
  ...extra,
});
const fence = (body: string) => `Some questions.\n\n\`\`\`boros-questions\n${body}\n\`\`\``;
const block = (...groups: unknown[]) => fence(JSON.stringify({ groups }));

function errorOf(text: string): string {
  const parsed = parseQuestions(text);
  if (!parsed || !("error" in parsed)) throw new Error("expected an error");
  return parsed.error;
}

describe("boros-questions blocks", () => {
  it("puts 'All recommended' before the emitted combinations of each group", () => {
    const own = { name: "Fast", answers: { db: 0 } };
    const second = { title: "UI", questions: [question("theme")] };
    expect(parseQuestions(block(group({ combinations: [own] }), second))).toEqual({
      groups: [
        { ...group(), combinations: [{ name: "All recommended", answers: { db: 1, cache: 0 } }, own] },
        { ...second, combinations: [{ name: "All recommended", answers: { theme: 1 } }] },
      ],
    });
  });

  it("finds nothing in a message without the block", () => {
    expect(parseQuestions("Just talking.")).toBeNull();
  });

  it("reads the last block of a message", () => {
    const text = `${fence("{")}\n${block(group({ title: "Last" }))}`;
    expect(parseQuestions(text)).toMatchObject({ groups: [{ title: "Last" }] });
  });

  it("names bad JSON", () => {
    expect(errorOf(fence("{"))).toMatch(/^invalid JSON: /);
  });

  const combination = (answers: Record<string, number>, name = "Mine") => ({ name, answers });
  const options = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `o${i}` }));
  const questions = (n: number) => Array.from({ length: n }, (_, i) => question(`q${i}`));

  it.each([
    ["no group", block(), "groups"],
    ["a group without a title", block(group({ title: "" })), "groups.0.title"],
    ["a group without questions", block(group({ questions: [] })), "groups.0.questions"],
    ["eleven questions", block(group({ questions: questions(11) })), "groups.0.questions"],
    ["one option", block(group({ questions: [question("db", { options: options(1) })] })), "options"],
    ["five options", block(group({ questions: [question("db", { options: options(5) })] })), "options"],
    [
      "a recommended option that does not exist",
      block(group({ questions: [question("db", { recommended: 2 })] })),
      'question "db" has no option 2',
    ],
    ["a reason of two lines", block(group({ questions: [question("db", { reason: "a\nb" })] })), "reason"],
    ["a repeated question id", block(group(), group()), 'question id "db" is repeated'],
    [
      "three combinations",
      block(group({ combinations: ["a", "b", "c"].map((n) => combination({ db: 0 }, n)) })),
      "groups.0.combinations",
    ],
    [
      "a combination naming an unknown question",
      block(group({ combinations: [combination({ nope: 0 })] })),
      'the group has no question "nope"',
    ],
    [
      "a combination naming another group's question",
      block(group({ combinations: [combination({ theme: 0 })] }), {
        title: "UI",
        questions: [question("theme")],
      }),
      'the group has no question "theme"',
    ],
    [
      "a combination with an out-of-range option",
      block(group({ combinations: [combination({ db: 2 })] })),
      'question "db" has no option 2',
    ],
    ["an empty combination", block(group({ combinations: [combination({})] })), "at least one question"],
    [
      "a combination taking the heart's name",
      block(group({ combinations: [combination({ db: 0 }, "All recommended")] })),
      "already taken",
    ],
    ["an unknown field", block(group({ extra: true })), "extra"],
  ])("rejects %s", (_name, text, error) => {
    expect(errorOf(text)).toContain(error);
  });
});

describe("chat messages with questions", () => {
  const message = (text: string, role: ChatMessage["role"] = "assistant"): ChatMessage => ({
    id: "m1",
    sessionId: "s1",
    role,
    text,
    at: "2026-01-01T00:00:00.000Z",
  });

  it.each(["head", "global"] as const)("adds the groups to a %s message and keeps its text", (kind) => {
    const sent = message(block(group()));
    const shown = withQuestions(sent, kind);
    expect(shown.text).toBe(sent.text);
    expect(shown.questions?.[0]?.combinations[0]?.name).toBe("All recommended");
  });

  it.each([
    ["without a block", message("hello"), "head"],
    ["with an invalid block", message(fence("{")), "head"],
    ["written by the user", message(block(group()), "user"), "head"],
    ["of a fang", message(block(group())), "fang"],
  ] as const)("leaves a message %s as it is", (_name, sent, kind) => {
    expect(withQuestions(sent, kind)).toStrictEqual(sent);
  });
});
