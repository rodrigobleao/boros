import { ProjectConfigSchema } from "@boros/application";
import { MIN_COMMIT_PREFIX_CHARS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { USAGE } from "../../constants.ts";

/** The line that opens the keys of a project file in the usage text. */
const KEYS_HEADING = "  A project file is a JSON document that may name:";

/** Where the meaning of a command, or of a key, starts on its line. */
const MEANING_COLUMN = 26;

/** The longest line of the entries of the commands from submit to doctor, which a new one keeps within. */
const COMMAND_WIDTH_CHARS = 96;

const LINES = USAGE.split("\n");

/** The lines of the usage text from the heading of the keys of a project file to the end. */
function keysSection(): string[] {
  const start = LINES.indexOf(KEYS_HEADING);
  expect(start).toBeGreaterThan(0);
  return LINES.slice(start + 1);
}

/** The key that a line names as its first word, in the layout of the commands, if it names one. */
function keyOf(line: string): string | undefined {
  const named = /^ {2}(\S+) +\S/.exec(line);
  const key = named?.[1];
  if (key === undefined || line.slice(0, MEANING_COLUMN).trim() !== key) return undefined;
  return line.charAt(MEANING_COLUMN) === " " ? undefined : key;
}

describe("the usage text", () => {
  it("says that a request may name up to which tier its change enters the trunk, and never that boros waits to let one in", () => {
    expect(USAGE).toContain("autonomy (T0 to T3), the request says up to which tier its change");
    expect(USAGE).toContain("what ended above what its request lets into");
    expect(USAGE.replace(/\s+/g, " ")).toContain(
      `only if that is the commit that the stream keeps; a beginning of its id of at least ${MIN_COMMIT_PREFIX_CHARS} characters is enough, such as the one that history and status show; boros never waits for this`,
    );
    expect(USAGE).not.toMatch(/waits to be let in|commit that waits/);
  });

  it("says that a request may name the streams it comes after, and what becomes of its own", () => {
    expect(USAGE.replace(/\s+/g, " ")).toContain(
      "with after (a list of streams of the project), it starts once they are in the trunk, and is parked when one of them ends elsewhere, until each of them is on its way again or in the trunk",
    );
  });

  it("says that a request may name the cancelled stream it replaces, and what becomes of those that waited on it", () => {
    expect(USAGE.replace(/\s+/g, " ")).toContain(
      "in the trunk; with replaces (one stream of the project that was cancelled or told to stop), every stream that waits on that one waits on the new one, which may not come after that one or after one that waits on it run [--wait]",
    );
  });

  it("says what the status holds: its counts, the line of a stream with its forecast and the last answer of its analyst, and the open troubles", () => {
    expect(USAGE.replace(/\s+/g, " ")).toContain(
      " status say how many streams of the project are under way, how many reached the trunk in the last day and how many troubles are open, and, while one cause stops the queue of the project, since when and why, and, while a check refuses the trunk by itself, since when, what it reported and how many streams wait for it; then say, on one line each, what else waits for you and what to do; then list the streams, where each one is, what it consumed, what it spent beside its forecast and the last answer of the analyst that read it once it passed that; then list the open troubles, which are what goes wrong and stops no work, each with since when report ",
    );
    expect(USAGE.replace(/\s+/g, " ")).toContain(
      "whether it is running, and for how long, and list the open troubles of its data folder, as status does",
    );
  });

  it("says that quota tells of every runtime the routes of the policy send work to, in the layout of the commands", () => {
    const start = LINES.findIndex((line) => line.startsWith("  quota "));
    expect(start).toBeGreaterThan(0);
    const end = LINES.findIndex(
      (line, index) => index > start && !line.startsWith(" ".repeat(MEANING_COLUMN)),
    );
    const entry = LINES.slice(start, end);
    expect(entry.length).toBeGreaterThan(1);
    expect(entry.join(" ").replace(/\s+/g, " ")).toContain(
      "quota say how much of its plan each runtime that the routes of the policy send work to has used, without spending any, and name each runtime whose quota boros cannot read",
    );
    expect(USAGE).not.toContain("the plan of the runtime is used");
    for (const line of entry) {
      expect(line.charAt(MEANING_COLUMN - 1)).toBe(" ");
      expect(line.charAt(MEANING_COLUMN)).not.toBe(" ");
      expect(line.length).toBeLessThanOrEqual(COMMAND_WIDTH_CHARS);
    }
  });

  it("says that issues lists what was found of the open issues or shows one whole, and changes nothing", () => {
    expect(USAGE.replace(/\s+/g, " ")).toContain(
      "consumed issues [<number>] [--json] list what an agent found of the open issues of the project, when its file says read in its issues: how many are open and wait to be read, what the readings of the last 7 days consumed, and, by kind of answer, each issue that was read; with a number, the whole answer of that issue, with what shows it and the request written again; no issue is closed or changed and no stream is opened from it: the owner decides stop ",
    );
  });

  it("says what drain, pause and go do, how they differ from stop and cancel, and how long an order stays", () => {
    expect(USAGE.replace(/\s+/g, " ")).toContain(
      " stop end the runs and the gates under way; the next run starts them again drain [<stream>...] [--all] start no stream that has not started: those that have go on to their end, their entry into the trunk included, and the others wait; the streams named here start all the same, with what they come after; for the project, or with --all for the whole installation of the data folder; unlike cancel, it ends and parks no stream pause [--all] let nothing go on, in the project or with --all in the whole installation: the runs and the gates under way are ended as stop ends them, with their work kept and no attempt spent; unlike after stop, no run and no serve starts them again before boros go go [--all] lift the order to drain or to pause of the project, or with --all the one of the installation: the work goes on where it was, in the order it had; such an order stays until boros go, through a restart and an update of boros, and a drain and a pause take the place of each other cancel <stream> [--why <text>] ",
    );
  });

  it("says that a run that waits also waits for an order to be lifted", () => {
    expect(USAGE.replace(/\s+/g, " ")).toContain(
      "go on when it takes work again, and, while an order to drain or to pause stands, for the boros go that lifts it status ",
    );
  });

  it("says what put-back goes back to, what it ends and what a boros started by hand needs", () => {
    expect(USAGE.replace(/\s+/g, " ")).toContain(
      " put-back go back to the version of boros that its last update from its own trunk replaced, when the doctor of that version says that it can work here; the commit given up is not tried again, and a newer one is; the boros that works in the data folder is ended, for the service to start it again, and the runs and the gates under way go on; one that was started by hand has to be started again by hand; the service that service install made goes back by itself from a version that did not prove itself backup <folder>",
    );
  });

  it("starts with how boros is called", () => {
    expect(LINES[0]).toMatch(/^usage: boros <command> --project <project\.json>/);
  });

  it("names every key of a project file on a line of its own, and nothing else", () => {
    const keys = Object.keys(ProjectConfigSchema.unwrap().in.shape);
    const named = keysSection().flatMap((line) => keyOf(line) ?? []);
    expect(keys.length).toBeGreaterThan(0);
    expect(named).toEqual(keys);
  });

  it("says where the whole description of a project file is", () => {
    const tail = keysSection().join(" ").replace(/\s+/g, " ");
    expect(tail).toContain(
      "The whole description is the schema of the project file, ProjectConfigSchema in packages/application/src/project/project.ts.",
    );
  });

  it("keeps the lines of the keys within the width of its first line", () => {
    const width = LINES[0]?.length ?? 0;
    const section = keysSection();
    expect(section.length).toBeGreaterThan(0);
    for (const line of section) expect(line.length).toBeLessThanOrEqual(width);
  });
});
