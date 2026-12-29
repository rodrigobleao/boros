import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { afterAll, describe, expect, it } from "vitest";
import { MAX_COPIES } from "../../constants.ts";
import { writeIn } from "../../testing/shop.ts";
import { countCopiesForTasks, shareTasksAmongCopies, workInCopies } from "../copies.ts";
import type { Copy } from "../outcome.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-copies-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const TWO_COPIES: readonly Copy[] = [
  { dir: "one", marks: "one.marks" },
  { dir: "two", marks: "two.marks" },
];

describe("the number of copies for some tasks", () => {
  const processors = availableParallelism();

  it("is one for each task, and one when there is none", () => {
    expect(countCopiesForTasks(1, processors)).toBe(1);
    expect(countCopiesForTasks(0, processors)).toBe(1);
    expect(countCopiesForTasks(processors, processors + 1)).toBe(processors);
  });

  it("is no more than the most asked, or than the machine has processors for", () => {
    expect(countCopiesForTasks(processors + 1, 1)).toBe(1);
    expect(countCopiesForTasks(processors + 1, processors + 2)).toBe(processors);
  });

  it("is no more than four when the most is not asked", () => {
    expect(countCopiesForTasks(MAX_COPIES + 1)).toBe(Math.min(MAX_COPIES, processors));
  });
});

describe("tasks shared among copies", () => {
  it("go each to the first copy that is free, and are answered in their own order", async () => {
    const lastIsDone = Promise.withResolvers<void>();
    const answered = await shareTasksAmongCopies(
      ["first", "second", "last"],
      TWO_COPIES,
      async (task, copy) => {
        if (task === "first") await lastIsDone.promise;
        if (task === "last") lastIsDone.resolve();
        return `${task} in ${copy.dir}`;
      },
    );
    expect(answered).toEqual(["first in one", "second in two", "last in two"]);
  });

  it("are taken no more after one failed, and the failure is passed on when the ones under way have ended", async () => {
    const failed = Promise.withResolvers<void>();
    const told: string[] = [];
    const work = async (task: string): Promise<void> => {
      told.push(`${task} taken`);
      if (task === "fails") {
        failed.resolve();
        throw new Error("this one failed");
      }
      await failed.promise;
      for (let turn = 0; turn < 10; turn += 1) await nextTurn();
      told.push(`${task} ended`);
    };
    await expect(
      shareTasksAmongCopies(["slow", "fails", "not taken", "nor this"], TWO_COPIES, work),
    ).rejects.toThrow("this one failed");
    expect(told).toEqual(["slow taken", "fails taken", "slow ended"]);
  });
});

describe("work in copies of a project", () => {
  const root = join(folder, "project");
  writeIn(root, "src/price.ts", "export const PRICE = 1;\n");
  writeIn(root, "data/large.bin", "large");
  const asked = { count: 2, notCopied: ["data"] };

  const listenersOfStops = () => ["SIGTERM", "SIGINT"].map((signal) => process.listenerCount(signal));

  it("has as many copies as asked, each without what is not copied, and takes them away when it ends", async () => {
    const seen = await workInCopies(root, asked, async (copies) => {
      await nextTurn();
      for (const { dir, marks } of copies) {
        expect(readFileSync(join(dir, "src/price.ts"), "utf8")).toBe("export const PRICE = 1;\n");
        expect(readdirSync(dir).sort()).toEqual(["node_modules", "src"]);
        expect(existsSync(marks)).toBe(false);
      }
      return copies;
    });
    const home = dirname(seen[0]?.dir ?? "");
    expect(seen).toEqual([
      { dir: join(home, "0"), marks: join(home, "0.marks") },
      { dir: join(home, "1"), marks: join(home, "1.marks") },
    ]);
    expect(basename(home)).toMatch(/^boros-mutation-\w+$/);
    expect(existsSync(home)).toBe(false);
  });

  it("takes the copies away and passes the failure on when the work fails", async () => {
    let home = "";
    const work = async ([copy]: readonly Copy[]): Promise<void> => {
      home = dirname(copy?.dir ?? "");
      expect(existsSync(home)).toBe(true);
      throw new Error("the work failed");
    };
    await expect(workInCopies(root, asked, work)).rejects.toThrow("the work failed");
    expect(existsSync(home)).toBe(false);
  });

  it("answers what the work answered when its copies are gone before it ends", async () => {
    const work = async ([copy]: readonly Copy[]): Promise<string> => {
      rmSync(dirname(copy?.dir ?? ""), { recursive: true });
      return "done";
    };
    expect(await workInCopies(root, asked, work)).toBe("done");
  });

  it("listens for being told to stop only while it goes on", async () => {
    const [terminates = 0, interrupts = 0] = listenersOfStops();
    const during = await workInCopies(root, asked, async () => listenersOfStops());
    expect(during).toEqual([terminates + 1, interrupts + 1]);
    expect(listenersOfStops()).toEqual([terminates, interrupts]);
  });
});
