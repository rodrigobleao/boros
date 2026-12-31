import { rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { IsolationSchema, RunReportSchema } from "@boros/application";
import { NO_USAGE } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClaudeRuntime } from "../claude-runtime.ts";
import {
  type FoldersOfTest,
  makeFoldersOfRun,
  replaceByLink,
  requestWithPlaces,
} from "../testing/folders-of-run.ts";
import { SESSION } from "../testing/messages.ts";
import { sessionsWithCommands } from "../testing/sessions-with-commands.ts";

let folders: FoldersOfTest;
beforeEach(() => {
  folders = makeFoldersOfRun();
});
afterEach(() => rmSync(folders.root, { recursive: true, force: true }));

const whyRefused = () =>
  `${folders.cache}: put the folder back at ${folders.cache}, or, if you moved it, name its real path in the policy and start boros again. It no longer leads there, as it did when boros started, so no command is started.`;

const replaceCache = () => replaceByLink(folders.cache, folders.elsewhere);
const requestThatOpensCache = (access: "write" | "read" = "write") =>
  requestWithPlaces(folders, { writablePaths: [folders.cache] }, { access });

describe.each(["write", "read"] as const)(
  "a run with the access %s, when a folder leads elsewhere",
  (access) => {
    it("starts no session, is put off as one that did not open, and keeps the session it was to pick up", async () => {
      const { startSession, sessions } = sessionsWithCommands([{}]);
      const request = { ...requestThatOpensCache(access), session: SESSION };
      replaceCache();
      const report = await new ClaudeRuntime({ startSession, now: () => 5_000 }).start(request);
      expect(sessions).toEqual([]);
      expect(report).toEqual({
        ending: { kind: "postponed", why: whyRefused(), unopened: true },
        usage: NO_USAGE,
        session: `${SESSION}~0~0~0~0~0`,
      });
      expect(RunReportSchema.safeParse(report).success).toBe(true);
    });

    it("carries out no other call of the session that changed it, whatever the tool, and ends it once", async () => {
      const { startSession, sessions } = sessionsWithCommands([
        { takesEffect: replaceCache },
        { tool: "Read" },
        { tool: "Bash" },
      ]);
      const report = await new ClaudeRuntime({ startSession }).start(requestThatOpensCache(access));
      const [session] = sessions;
      expect(session?.calls.map(({ kind }) => kind)).toEqual(["carried_out", "refused", "refused"]);
      expect(session).toMatchObject({ interrupts: 1, closed: true });
      expect(sessions).toHaveLength(1);
      expect(report.ending).toEqual({ kind: "postponed", why: whyRefused(), unopened: true });
      expect(report.usage).toMatchObject({ outputTokens: 800, costMicroUsd: 42_100, turns: 5 });
      expect(report.session).toContain(SESSION);
    });
  },
);

describe("a call that is refused because a folder leads elsewhere", () => {
  it("refuses the call before it tells the session to end", async () => {
    const { startSession, sessions } = sessionsWithCommands([{ takesEffect: replaceCache }, {}]);
    await new ClaudeRuntime({ startSession }).start(requestThatOpensCache());
    expect(sessions[0]?.calls[1]).toEqual({
      kind: "refused",
      interruptedBefore: false,
      answer: {
        continue: false,
        stopReason: whyRefused(),
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: whyRefused(),
        },
      },
    });
  });

  it("puts the run off, though the session went on to an answer", async () => {
    const { startSession } = sessionsWithCommands([{ takesEffect: replaceCache }, {}]);
    const goesOn: typeof startSession = (params) =>
      Object.assign(startSession(params), { interrupt: async () => undefined });
    const report = await new ClaudeRuntime({ startSession: goesOn }).start(requestThatOpensCache());
    expect(report.ending).toMatchObject({ kind: "postponed", unopened: true });
  });
});

describe("a run whose folders are as they were", () => {
  it("has every call carried out and answers, also with a folder named through a link and one to come", async () => {
    const link = join(folders.root, "link");
    symlinkSync(folders.root, link);
    const writablePaths = [join(link, "cache"), join(folders.root, "to-come")];
    const { startSession, sessions } = sessionsWithCommands([{}, { tool: "Edit" }]);
    const request = requestWithPlaces(folders, { writablePaths });
    const report = await new ClaudeRuntime({ startSession }).start(request);
    expect(sessions[0]?.calls.map(({ kind }) => kind)).toEqual(["carried_out", "carried_out"]);
    expect(sessions[0]?.interrupts).toBe(0);
    expect(report.ending.kind).toBe("answered");
  });
});

describe("a research run, which opens no folder", () => {
  it("starts and is asked nothing before a call, though a folder of the policy leads elsewhere", async () => {
    replaceCache();
    replaceByLink(folders.workspace, folders.elsewhere);
    const isolation = IsolationSchema.parse({ writablePaths: [folders.cache] });
    const { startSession, sessions } = sessionsWithCommands([{ tool: "WebSearch" }]);
    const request = requestWithPlaces(folders, {}, { isolation, purpose: "research", access: "web" });
    const report = await new ClaudeRuntime({ startSession }).start(request);
    expect(sessions[0]?.calls.map(({ kind }) => kind)).toEqual(["carried_out"]);
    expect(report.ending.kind).toBe("answered");
  });
});
