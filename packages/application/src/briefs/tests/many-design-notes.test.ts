import { filled } from "@boros/kernel/testing";
import { describe, expect, it } from "vitest";
import { TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { joinDesignNotesFromTrunk, listDesignNotesNamedIn } from "../design-notes.ts";

const pathsOf = (count: number) =>
  Array.from({ length: count }, (_, index) => `docs/design/note-${index}.md`);

async function tellNotesNamed(count: number) {
  const app = testApplication({});
  const asked: string[] = [];
  const { trunkFile } = app.world;
  app.world.trunkFile = async (project, path, ...commit) => {
    asked.push(path);
    return trunkFile(project, path, ...commit);
  };
  const told = await joinDesignNotesFromTrunk(app, TEST_PROJECT, pathsOf(count).join(" "));
  return { asked, told };
}

const missing = (path: string) => `The request names a design note that the trunk does not hold: ${path}`;

describe("the design notes of an intent that names many", () => {
  it("names the first notes of an intent that names more than a brief has lines for, and says how many it leaves out", async () => {
    const { asked, told } = await tellNotesNamed(121);
    const listed = pathsOf(120);
    expect(asked).toEqual(listed);
    expect(told).toBe(
      [
        ...listed.map(missing),
        "Design notes that the request names too and this brief has no room to list: 1.",
      ].join("\n\n"),
    );
  });

  it("names each note, and says nothing of others, when the brief has a line for every one", async () => {
    const { told } = await tellNotesNamed(120);
    expect(told).toBe(pathsOf(120).map(missing).join("\n\n"));
  });

  it("are none for a name longer than the name of a file may be", () => {
    const ending = ".md";
    const longest = `docs/design/${filled("n", 255 - ending.length)}${ending}`;
    const longer = `docs/design/${filled("n", 256 - ending.length)}${ending}`;
    expect(listDesignNotesNamedIn(`Follow ${longer} and ${longest}.`)).toEqual([longest]);
  });
});
