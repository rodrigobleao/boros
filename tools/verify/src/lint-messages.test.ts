import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The message of a rule of boros's own is what an agent reads when it is refused, and it does what the
 * message says. So each one names the rule, says what is wrong, and names one way out that mends the
 * code: never a comment, a suppression or a cast, which only hide what the rule saw.
 */

const REPO_ROOT = join(import.meta.dirname, "..", "..", "..");
const LINT_RULES_DIR = "lint-rules";
const BIOME_CONFIGURATION = "biome.json";
const MESSAGE_OF_A_PLUGIN = /message="([^"]*)"/g;
const KEYS_WHOSE_TEXTS_ARE_MESSAGES = new Set(["message", "deniedGlobals"]);
/** The name of the rule, what is wrong, and at least one more sentence: the way out. */
const FORM_OF_A_MESSAGE = /^boros\/[a-z-]+: .+\. [A-Z].*\.$/s;
const WAYS_OUT_THAT_HIDE = [
  /\bcomments?\b/i,
  /suppress/i,
  /\bignore/i,
  /biome-ignore/,
  /@ts-/,
  /eslint-disable/,
  /\bcasts?\b/i,
  /\bas unknown\b/,
];
const END_OF_THE_CLOCK_BOUND = "leave it to the time limit of the test.";

type Message = Readonly<{ where: string; text: string }>;

function messagesOfPlugins(): Message[] {
  return readdirSync(join(REPO_ROOT, LINT_RULES_DIR))
    .filter((name) => name.endsWith(".grit"))
    .flatMap((name) => {
      const text = readFileSync(join(REPO_ROOT, LINT_RULES_DIR, name), "utf8");
      return [...text.matchAll(MESSAGE_OF_A_PLUGIN)].map((found) => ({
        where: `${LINT_RULES_DIR}/${name}`,
        text: found[1] ?? "",
      }));
    });
}

function textsUnder(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null) return [];
  return Object.values(value).flatMap(textsUnder);
}

function messagesUnder(value: unknown): string[] {
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, inside]) =>
    KEYS_WHOSE_TEXTS_ARE_MESSAGES.has(key) ? textsUnder(inside) : messagesUnder(inside),
  );
}

function messagesOfBiome(): Message[] {
  const configuration: unknown = JSON.parse(readFileSync(join(REPO_ROOT, BIOME_CONFIGURATION), "utf8"));
  return [...new Set(messagesUnder(configuration))].map((text) => ({ where: BIOME_CONFIGURATION, text }));
}

function messagesOutOfForm(messages: readonly Message[]): string[] {
  return messages
    .filter(
      ({ text }) => !FORM_OF_A_MESSAGE.test(text) || WAYS_OUT_THAT_HIDE.some((hides) => hides.test(text)),
    )
    .map(({ where, text }) => `${where}: ${text}`);
}

describe("the messages of the rules of boros's own", () => {
  it("are read from every plugin and from the settings of Biome", () => {
    const plugins = readdirSync(join(REPO_ROOT, LINT_RULES_DIR)).filter((name) => name.endsWith(".grit"));
    expect(new Set(messagesOfPlugins().map(({ where }) => where)).size).toBe(plugins.length);
    expect(messagesOfBiome().length).toBeGreaterThan(plugins.length);
  });

  it("name the rule, say what is wrong and name a way out that is no comment, suppression or cast", () => {
    expect(messagesOutOfForm([...messagesOfPlugins(), ...messagesOfBiome()])).toEqual([]);
  });

  it("end the one on bounding work by the clock at the time limit of the test", () => {
    const clockBound = messagesOfPlugins().filter(({ where }) => where.endsWith("no-clock-bound.grit"));
    expect(clockBound.map(({ text }) => text.endsWith(END_OF_THE_CLOCK_BOUND))).toEqual([true]);
  });
});

describe("the form that a message is held to", () => {
  it.each([
    ["names no rule", "give this number a name. Declare a constant."],
    ["names no way out", "boros/kernel-purity: the kernel reaches nothing through globalThis."],
    [
      "advises a comment",
      "boros/no-clock-bound: a test fails on a loaded machine. If it must, say so in a comment.",
    ],
    ["advises a suppression", "boros/no-loose-number: give it a name. Or add biome-ignore above it."],
    ["advises a cast", "boros/no-any: the type is lost. Cast it to the type you expect."],
    ["advises to ignore it", "boros/no-loose-number: give it a name. Ignore it in a test."],
  ])("refuses a message that %s", (_what, text) => {
    expect(messagesOutOfForm([{ where: "a rule", text }])).toEqual([`a rule: ${text}`]);
  });

  it("lets through a message that names the rule, the fault and the fix", () => {
    const text =
      "boros/no-ambient-randomness: a random value makes a run impossible to replay. Take the value as a parameter.";
    expect(messagesOutOfForm([{ where: "a rule", text }])).toEqual([]);
  });
});
