import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type FilesAndMovesOfTrunk, MAX_FINDINGS_OF_A_PART, MAX_SEEN_CHARS } from "@boros/application";
import { CommitIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  judges,
  makeSettingsBench,
  NO_FILE_OF_ANY_TRUNK,
  warningOfPolicy,
} from "../../testing/settings-bench.ts";
import { SettingsCheckup } from "../doctor-settings.ts";

let bench: ReturnType<typeof makeSettingsBench>;
beforeEach(() => {
  bench = makeSettingsBench();
});
afterEach(() => bench.remove());

describe("what the doctor tells of settings, within its limits", () => {
  const COMMIT = CommitIdSchema.parse("a".repeat(40));
  const trunkInMemory = (to: readonly string[]): FilesAndMovesOfTrunk => ({
    listFilesOfTrunk: async () => ({ commit: COMMIT, paths: to }),
    listMovesOldestFirst: async () => to.map((path, index) => ({ from: `old/${index}`, to: path })),
  });
  const lookAtMoved = async (to: readonly string[], ...patterns: string[]) => {
    const shop = bench.writeProject("shop", "/repositories/shop.git");
    return bench.look([shop], judges(...patterns), new SettingsCheckup(trunkInMemory(to)));
  };
  const longPath = (name: string, chars: number) => `${name}/${"x".repeat(chars)}`;

  it("names fewer files when their paths are long, and none when one alone is too long", async () => {
    const three = [longPath("a", 100), longPath("b", 100), longPath("c", 100)];
    const [named] = await lookAtMoved(three, "old/**");
    expect(named?.seen).toContain(`is now \`${three[0]}\`, \`${three[1]}\` and 1 more of the project shop.`);
    expect(named?.seen.length).toBeLessThanOrEqual(MAX_SEEN_CHARS);

    const two = [longPath("a", 180), longPath("b", 180)];
    expect((await lookAtMoved(two, "old/**"))[0]?.seen).toContain(`is now \`${two[0]}\` and 1 more of`);

    expect(await lookAtMoved([longPath("a", 400)], "old/**")).toEqual([
      warningOfPolicy(
        `\`risk.judges.paths\` names \`old/**\`, ${NO_FILE_OF_ANY_TRUNK}; what it matched moved, to places too long to say here.`,
      ),
    ]);
  });

  it("names a place whose sentence has just the length that a finding may have, and not one letter more", async () => {
    const said = (path: string) =>
      `\`risk.judges.paths\` names \`old/**\`, ${NO_FILE_OF_ANY_TRUNK}; what it matched is now \`${path}\` of the project shop.`;
    const longest = longPath("a", MAX_SEEN_CHARS - said("a/").length);
    expect((await lookAtMoved([longest], "old/**"))[0]?.seen).toBe(said(longest));
    expect((await lookAtMoved([`${longest}x`], "old/**"))[0]?.seen).toContain(
      "to places too long to say here",
    );
  });

  it("cuts a pattern past 160 letters, with a mark", async () => {
    const whole = "w".repeat(160);
    const [kept, cut] = await lookAtMoved([], whole, `${whole}w`);
    expect(kept?.seen).toContain(`\`${whole}\`, which`);
    expect(cut?.seen).toContain(`\`${whole}…\`, which`);
  });

  it("takes out of a path what would command a terminal", async () => {
    const [found] = await lookAtMoved(["new/\u001b[31mred\u001b[0m\n.ts"], "old/**");
    expect(found?.seen).toContain("is now `new/red.ts` of");
  });

  it("tells as many as a part may, or one less and how many more there are", async () => {
    const shop = bench.writeProject("shop", "/repositories/shop.git");
    const part = new SettingsCheckup(trunkInMemory([]));
    const lookAtMany = (count: number) => {
      const patterns = Array.from({ length: count }, (_, index) => `gone-${index}`);
      const lists = [patterns.slice(0, 50), patterns.slice(50, 100), patterns.slice(100)];
      const rules = lists.filter(({ length }) => length > 0).map((paths) => ({ tier: "T3", paths }));
      return bench.look([shop], { risk: { rules } }, part);
    };
    const all = await lookAtMany(MAX_FINDINGS_OF_A_PART);
    expect(all).toHaveLength(MAX_FINDINGS_OF_A_PART);
    expect(all.at(-1)?.seen).toContain("`gone-99`");

    const past = await lookAtMany(MAX_FINDINGS_OF_A_PART + 1);
    expect(past).toHaveLength(MAX_FINDINGS_OF_A_PART);
    expect(past.at(-2)?.seen).toContain("`gone-98`");
    expect(past.at(-1)).toEqual({
      name: "settings",
      status: "warn",
      seen: "2 more warnings about settings are not told here.",
      advice: "Correct the ones that are told and look again: the others are told then.",
    });
  });

  it("says that the history could not be read, after the trunk was, and tells the pattern without a place", async () => {
    const shop = bench.writeProject("shop", "/repositories/shop.git");
    const part = new SettingsCheckup({
      ...trunkInMemory([]),
      listMovesOldestFirst: async () => {
        throw new Error("no history in /repositories/shop.git");
      },
    });
    expect(await bench.look([shop], judges("checks/**"), part)).toEqual([
      expect.objectContaining({
        project: "shop",
        status: "warn",
        seen: "The history of the trunk could not be read, so where files moved to in it is not known.",
        said: "no history in the repository",
      }),
      warningOfPolicy(`\`risk.judges.paths\` names \`checks/**\`, ${NO_FILE_OF_ANY_TRUNK}.`),
    ]);
  });

  it("counts the patterns that may match nothing also when a history could not be read, and not when a trunk could not", async () => {
    const shop = bench.writeProject("shop", "/repositories/shop.git", { generated: ["gone.lock"] });
    const broken = join(bench.folder, "broken.json");
    writeFileSync(broken, "{");
    const fail = async () => {
      throw new Error("git failed");
    };
    const tellWithout = async (unread: Partial<FilesAndMovesOfTrunk>) => {
      const part = new SettingsCheckup({ ...trunkInMemory([]), ...unread });
      const found = await bench.look([shop, broken], judges("checks/**"), part);
      return found.map(({ seen }) => seen);
    };
    expect(await tellWithout({ listMovesOldestFirst: fail })).toEqual([
      "The history of the trunk could not be read, so where files moved to in it is not known.",
      "1 pattern of the policy may match nothing: no project that could be read has a file for it, and not every project could be read.",
      "`generated` names `gone.lock`, which matches no file of the trunk.",
    ]);
    expect(await tellWithout({ listFilesOfTrunk: fail })).toEqual([
      "The files of the trunk could not be read, so no setting of this project, and no pattern of the policy, can be said to match nothing.",
    ]);
  });
});
