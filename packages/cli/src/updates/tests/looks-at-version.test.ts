import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeShellProgram } from "../../testing/programs.ts";
import { scriptThatAnswersFindings } from "../../testing/update-bench.ts";
import { type LookAtVersion, looksFromCheapest, type VersionLookedAt } from "../looks-at-version.ts";
import { RUNTIME_OF_THIS_BOROS } from "../self-updates.ts";
import type { ServedVersion } from "../served-version.ts";

const PID = 4_000_001;
const STARTED = "Tue Dec 29 10:00:00 2026";
const HEALTH_URL = "http://127.0.0.1:8787/healthz";
const FLAGS = ["--data", "/data folder", "--project", "/shop.json", "--listen", "127.0.0.1:8787"];
const DISK = { name: "disk", status: "ok", seen: "There is room." };
const RUNTIME_LEFT = { name: "claude", status: "absent", seen: "Not used." };
const GATES_WRONG = { name: "gates", project: "shop", status: "wrong", seen: "No image.", said: "Pull it." };

vi.mock("@boros/jobs", async (actual) => ({
  ...(await actual<object>()),
  startOf: async (pid: number) => {
    if (pid === 13) throw new Error("The processes of the machine could not be listed: EPERM");
    return pid === PID ? STARTED : undefined;
  },
}));

let folder: string;
let stop: AbortController;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "boros-looks-")));
  stop = new AbortController();
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(folder, { recursive: true, force: true });
});

function servedAs(pid: number | undefined): ServedVersion {
  return {
    pid,
    ended: new Promise(() => {}),
    tellToEnd: () => {},
    endInTime: () => {},
  };
}

function looks(change: Partial<VersionLookedAt> = {}): Record<"pass" | "api" | "doctor", LookAtVersion> {
  const runtime = { ...RUNTIME_OF_THIS_BOROS, folder: "/opt/boros", node: join(folder, "node") };
  const usual = { dataDir: folder, runtime, flags: FLAGS, healthUrl: HEALTH_URL };
  const [pass, api, doctor, ...others] = looksFromCheapest({ ...usual, ...change });
  if (pass === undefined || api === undefined || doctor === undefined) throw new Error("A look is missing.");
  expect(others).toEqual([]);
  return { pass, api, doctor };
}

describe("the look at the first pass of a version", () => {
  const written = (content: string) => writeFileSync(join(folder, "first-pass.json"), content);

  it("finds nothing wrong when the file names the version by its process and its start", async () => {
    written(JSON.stringify({ pid: PID, startedAt: STARTED }));

    expect(await looks().pass(servedAs(PID), stop.signal)).toBeUndefined();
  });

  it.each([
    ["there is no file", () => {}, PID],
    ["the file names another process", () => written(JSON.stringify({ pid: PID, startedAt: STARTED })), 7],
    ["an earlier process had its id", () => written(JSON.stringify({ pid: PID, startedAt: "x" })), PID],
    ["the file names no process", () => written("{"), PID],
    ["the version has no process", () => {}, undefined],
  ])("says that no pass ended when %s", async (_what, prepare, pid) => {
    prepare();

    expect(await looks().pass(servedAs(pid), stop.signal)).toBe("No pass of its work ended well.");
  });

  it("says that it could not tell when the processes cannot be listed", async () => {
    written(JSON.stringify({ pid: 13, startedAt: STARTED }));

    expect(await looks().pass(servedAs(13), stop.signal)).toBe(
      "Whether a pass of its work ended well could not be read: The processes of the machine could not be listed: EPERM",
    );
  });
});

describe("the look at the API of a version", () => {
  it.each([
    [200, undefined],
    [204, undefined],
    [500, `Its API answered 500 at ${HEALTH_URL}.`],
    [404, `Its API answered 404 at ${HEALTH_URL}.`],
  ])("reads the answer %d", async (status, wrong) => {
    const cancelled: number[] = [];
    const body = () => new ReadableStream({ cancel: () => void cancelled.push(status) });
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(url);
      return new Response(status === 204 ? null : body(), { status });
    });

    expect(await looks().api(servedAs(PID), stop.signal)).toBe(wrong);
    expect(asked).toEqual([HEALTH_URL]);
    expect(cancelled).toEqual(status === 204 ? [] : [status]);
  });

  it("says why there was no answer", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("fetch failed")));

    expect(await looks().api(servedAs(PID), stop.signal)).toBe(
      `Its API did not answer at ${HEALTH_URL}: fetch failed`,
    );
  });

  const neverAnswers = (_url: string, { signal }: { signal: AbortSignal }) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
    });

  it("gives up on an API that takes the question and never answers", async () => {
    vi.stubGlobal("fetch", neverAnswers);

    expect(await looks({ answerTimeoutMs: 5 }).api(servedAs(PID), stop.signal)).toBe(
      `Its API did not answer at ${HEALTH_URL}: The operation was aborted due to timeout`,
    );
  });

  it("ends when it is stopped", async () => {
    vi.stubGlobal("fetch", neverAnswers);
    const looking = looks().api(servedAs(PID), stop.signal);

    stop.abort(new Error("stopped"));

    expect(await looking).toBe(`Its API did not answer at ${HEALTH_URL}: stopped`);
  });
});

describe("the look of the doctor of a version", () => {
  const programs = (script: string) => writeShellProgram(folder, "node", script);

  it("asks the doctor of that version, with the flags of serve, and finds nothing wrong", async () => {
    programs(`printf '<%s>' "$@" > '${folder}/asked'\n${scriptThatAnswersFindings(DISK, RUNTIME_LEFT)}`);

    expect(await looks().doctor(servedAs(PID), stop.signal)).toBeUndefined();
    const asked = ["/opt/boros/packages/cli/bin/boros.mjs", "doctor", "--json", ...FLAGS];
    expect(readFileSync(join(folder, "asked"), "utf8")).toBe(asked.map((flag) => `<${flag}>`).join(""));
  });

  it("finds nothing wrong when that doctor had nothing to look at", async () => {
    programs(scriptThatAnswersFindings());

    expect(await looks().doctor(servedAs(PID), stop.signal)).toBeUndefined();
  });

  it.each([
    [
      "it finds something wrong",
      `${scriptThatAnswersFindings(DISK, GATES_WRONG)}\nexit 1`,
      ["  gates (shop): No image.", "  Pull it."],
    ],
    [
      "it finds something wrong and ends well all the same",
      scriptThatAnswersFindings(DISK, GATES_WRONG),
      ["  gates (shop): No image.", "  Pull it."],
    ],
    ["it ends well and answers nothing that can be read", "echo hello", ["  hello"]],
  ])("says what the doctor said when %s", async (_what, script, said) => {
    programs(script);

    expect(await looks().doctor(servedAs(PID), stop.signal)).toBe(
      ["Its doctor did not say that it can work here:", ...said].join("\n"),
    );
  });

  it("does not trust a doctor that finds all well and then fails", async () => {
    programs(`${scriptThatAnswersFindings(DISK)}\nexit 3`);

    expect(await looks().doctor(servedAs(PID), stop.signal)).toContain(`${folder}/node ended with 3.`);
  });

  it("ends the doctor at its time limit, or when it is stopped", async () => {
    mkdirSync(join(folder, "data"));
    programs("exec sleep 60");
    const runtime = { ...RUNTIME_OF_THIS_BOROS, folder: "/opt/boros", node: join(folder, "node") };
    const limited = { ...runtime, timeoutsMs: { ...runtime.timeoutsMs, doctor: 5 } };

    expect(await looks({ runtime: limited }).doctor(servedAs(PID), stop.signal)).toContain(
      "was ended at its time limit of 5 ms.",
    );
    const looking = looks().doctor(servedAs(PID), stop.signal);
    stop.abort();
    expect(await looking).toContain("was stopped.");
  });
});
