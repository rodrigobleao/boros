import { describe, expect, it } from "vitest";
import { KEPT_LOG_DIR } from "../../constants.ts";
import {
  folderOfRecordedLine,
  keptLogFindings,
  kindsOfTheLog,
  type RecordedLine,
  recordedLinesTouchedByPatch,
} from "../kept-log.ts";

const KINDS = {
  events: [{ name: "StreamOpened", optionalKeys: [] }],
  commands: [{ name: "OpenStream", optionalKeys: [] }],
  effects: [{ name: "PlanWork", optionalKeys: [] }],
};

function recordedLineHolding(path: string, keys: readonly string[]): RecordedLine {
  return { status: "read", path, keys };
}

const EVERY_KIND_RECORDED = [
  `${KEPT_LOG_DIR}/events/StreamOpened.intent-only.json`,
  `${KEPT_LOG_DIR}/commands/OpenStream.intent-only.json`,
  `${KEPT_LOG_DIR}/effects/PlanWork.intent.json`,
].map((path) => recordedLineHolding(path, []));

const RECORDED_LINE = `${KEPT_LOG_DIR}/events/StreamOpened.intent-only.json`;

const FIX_OF_A_TOUCHED_LINE =
  "Put the file back as it was. If the reader no longer takes it, mend the reader in packages/kernel/src/state/stored.ts, never the line, and record a new shape in a new file beside it.";

function patchThatEdits(path: string, removedRow = '-  "intent": "Sell books."'): string {
  return `diff --git a/${path} b/${path}\nindex 1111111..2222222 100644\n--- a/${path}\n+++ b/${path}\n@@ -3 +3 @@\n${removedRow}\n+  "intent": "Sell more books."\n`;
}

function patchThatAdds(path: string): string {
  return `diff --git a/${path} b/${path}\nnew file mode 100644\nindex 0000000..1111111\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+{}\n`;
}

function patchThatRemoves(path: string): string {
  return `diff --git a/${path} b/${path}\ndeleted file mode 100644\nindex 1111111..0000000\n--- a/${path}\n+++ /dev/null\n@@ -1 +0,0 @@\n-{}\n`;
}

function patchThatMoves(from: string, to: string): string {
  return `diff --git a/${from} b/${to}\nsimilarity index 100%\nrename from ${from}\nrename to ${to}\n`;
}

describe("the kept log of the repository rules", () => {
  it("takes a repository with a recorded line of every kind, and a change that only adds lines", () => {
    const added = `${KEPT_LOG_DIR}/events/StreamOpened.asked-in-an-issue.json`;
    const patch = `${patchThatAdds(added)}${patchThatEdits("src/shop.ts")}`;

    expect(keptLogFindings(KINDS, EVERY_KIND_RECORDED, patch)).toEqual([]);
    expect(keptLogFindings(KINDS, EVERY_KIND_RECORDED, undefined)).toEqual([]);
  });

  it("refuses a change that edits a recorded line, and says to mend the reader", () => {
    expect(keptLogFindings(KINDS, EVERY_KIND_RECORDED, patchThatEdits(RECORDED_LINE))).toEqual([
      {
        rule: "boros/kept-log",
        where: RECORDED_LINE,
        problem:
          "The change edits a recorded line of the kept log. A kept log is what an older boros wrote, and the log of an installation holds it for ever: it is never edited.",
        fix: FIX_OF_A_TOUCHED_LINE,
      },
    ]);
  });

  it("refuses a change that removes a recorded line, or a whole stream", () => {
    const stream = `${KEPT_LOG_DIR}/streams/first-delivery.jsonl`;
    const patch = `${patchThatRemoves(RECORDED_LINE)}${patchThatRemoves(stream)}`;

    expect(keptLogFindings(KINDS, EVERY_KIND_RECORDED, patch)).toEqual(
      [RECORDED_LINE, stream].map((where) => ({
        rule: "boros/kept-log",
        where,
        problem:
          "The change removes or moves a recorded line of the kept log. A kept log is what an older boros wrote, and the log of an installation holds it for ever: it is never edited.",
        fix: FIX_OF_A_TOUCHED_LINE,
      })),
    );
  });

  it("takes a recorded line that moved, whole or edited, for one that was removed from where it was", () => {
    const moved = `${KEPT_LOG_DIR}/events/StreamOpened.renamed.json`;
    const editedAsItMoved = patchThatMoves(RECORDED_LINE, moved).replace(
      "similarity index 100%",
      "similarity index 90%",
    );
    const withItsLines = `${editedAsItMoved}--- a/${RECORDED_LINE}\n+++ b/${moved}\n@@ -1 +1 @@\n-{}\n+{ }\n`;

    expect(recordedLinesTouchedByPatch(patchThatMoves(RECORDED_LINE, moved))).toEqual([
      { path: RECORDED_LINE, removed: true },
    ]);
    expect(recordedLinesTouchedByPatch(withItsLines)).toEqual([{ path: RECORDED_LINE, removed: true }]);
  });

  it("reads which file a part of the patch is about from its header alone, not from the lines it changes", () => {
    const lookalike = `--- a/${RECORDED_LINE}`;
    expect(recordedLinesTouchedByPatch(patchThatEdits("docs/notes.md", lookalike))).toEqual([]);
    expect(recordedLinesTouchedByPatch(patchThatEdits(RECORDED_LINE))).toEqual([
      { path: RECORDED_LINE, removed: false },
    ]);
  });

  it("starts a part of the patch only at a line that starts a file, not at a line that holds its words", () => {
    const groupOfLines = `@@ -1,2 +1 @@\n-run the tests with --git off\n--- a/${RECORDED_LINE}\n+run them\n`;
    const patch = `diff --git a/docs/notes.md b/docs/notes.md\n--- a/docs/notes.md\n+++ b/docs/notes.md\n${groupOfLines}`;

    expect(recordedLinesTouchedByPatch(patch)).toEqual([]);
  });

  it("reads nothing of what comes before the first file, such as the message that git format-patch writes", () => {
    const message = `From 1 Mon Sep 17 00:00:00 2001\nSubject: tidy the notes\n\ndiffs below move nothing:\nrename from ${RECORDED_LINE}\n---\n`;

    expect(recordedLinesTouchedByPatch(`${message}${patchThatEdits("docs/notes.md")}`)).toEqual([]);
  });

  it("takes for removed only a file whose patch says it is no more, not one that says the words", () => {
    const sayingTheWords = patchThatEdits(RECORDED_LINE, "-deleted file mode");

    expect(recordedLinesTouchedByPatch(sayingTheWords)).toEqual([{ path: RECORDED_LINE, removed: false }]);
    expect(recordedLinesTouchedByPatch(patchThatRemoves(RECORDED_LINE))).toEqual([
      { path: RECORDED_LINE, removed: true },
    ]);
  });

  it("leaves alone a folder whose name only starts as the kept log does", () => {
    const beside = `${KEPT_LOG_DIR}-notes/events/StreamOpened.intent-only.json`;
    expect(keptLogFindings(KINDS, EVERY_KIND_RECORDED, patchThatEdits(beside))).toEqual([]);
  });

  it("refuses a kind of event, of command and of effect that has no recorded line, and says where to add one", () => {
    const kinds = {
      events: [{ name: "RunRefused", optionalKeys: [] }],
      commands: [{ name: "AfterEnded", optionalKeys: [] }],
      effects: [{ name: "Announce", optionalKeys: [] }],
    };

    expect(keptLogFindings(kinds, EVERY_KIND_RECORDED, undefined)).toEqual([
      {
        rule: "boros/kept-log",
        where: `${KEPT_LOG_DIR}/events`,
        problem:
          "The event RunRefused has no recorded line. Without one, nothing holds a later change of its schema to what boros writes today.",
        fix: `Add ${KEPT_LOG_DIR}/events/RunRefused.<what it shows>.json: one event as the store keeps it, { "meta": ..., "body": ... }, with plain values made up for it.`,
      },
      {
        rule: "boros/kept-log",
        where: `${KEPT_LOG_DIR}/commands`,
        problem:
          "The command AfterEnded has no recorded line. Without one, nothing holds a later change of its schema to what boros writes today.",
        fix: `Add ${KEPT_LOG_DIR}/commands/AfterEnded.<what it shows>.json: one command as StreamCommandSchema reads it, with plain values made up for it.`,
      },
      {
        rule: "boros/kept-log",
        where: `${KEPT_LOG_DIR}/effects`,
        problem:
          "The effect Announce has no recorded line. Without one, nothing holds a later change of its schema to what boros writes today.",
        fix: `Add ${KEPT_LOG_DIR}/effects/Announce.<what it shows>.json: one effect as the store keeps it, with plain values made up for it.`,
      },
    ]);
  });

  it("counts a recorded line only in the folder of its kind, under its whole name, as a file of JSON", () => {
    const wherever = [
      `${KEPT_LOG_DIR}/commands/StreamOpened.intent-only.json`,
      `${KEPT_LOG_DIR}/events/StreamOpenedTwice.intent-only.json`,
      `${KEPT_LOG_DIR}/events/StreamOpened.intent-only.txt`,
    ].map((path) => recordedLineHolding(path, []));
    const kinds = { events: [{ name: "StreamOpened", optionalKeys: [] }], commands: [], effects: [] };

    expect(keptLogFindings(kinds, wherever, undefined).map(({ problem }) => problem)).toEqual([
      "The event StreamOpened has no recorded line. Without one, nothing holds a later change of its schema to what boros writes today.",
    ]);
  });

  it("refuses an optional field that no recorded line of its kind holds, names it, and says where to record it", () => {
    const kinds = {
      events: [{ name: "PlanningStarted", optionalKeys: ["standsInFor"] }],
      commands: [],
      effects: [],
    };
    const lines = [
      recordedLineHolding(`${KEPT_LOG_DIR}/events/PlanningStarted.planner-route.json`, ["type", "route"]),
      recordedLineHolding(`${KEPT_LOG_DIR}/events/RunStarted.stands-in.json`, ["type", "standsInFor"]),
    ];

    expect(keptLogFindings(kinds, lines, undefined)).toEqual([
      {
        rule: "boros/kept-log",
        where: `${KEPT_LOG_DIR}/events`,
        problem:
          "No recorded line of the event PlanningStarted holds its optional field standsInFor. Without one, a later change that renames or tightens the field stops reading what boros writes today, and no test fails.",
        fix: `Add ${KEPT_LOG_DIR}/events/PlanningStarted.<what it shows>.json holding standsInFor: one event as the store keeps it, { "meta": ..., "body": ... }, with plain values made up for it. Never drop the field from the schema to quiet this check.`,
      },
    ]);
  });

  it("takes an optional field that one recorded line of its kind holds, though another line does not", () => {
    const kinds = {
      events: [{ name: "PlanningStarted", optionalKeys: ["standsInFor"] }],
      commands: [],
      effects: [],
    };
    const lines = [
      recordedLineHolding(`${KEPT_LOG_DIR}/events/PlanningStarted.planner-route.json`, ["type", "route"]),
      recordedLineHolding(`${KEPT_LOG_DIR}/events/PlanningStarted.stands-in.json`, ["type", "standsInFor"]),
    ];

    expect(keptLogFindings(kinds, lines, undefined)).toEqual([]);
  });

  it("gives a finding for each field that is missing, of a command and of an effect as of an event", () => {
    const kinds = {
      events: [],
      commands: [{ name: "OpenStream", optionalKeys: ["askedIn", "evidence", "corrects"] }],
      effects: [{ name: "PlanWork", optionalKeys: ["notBefore"] }],
    };
    const lines = [
      recordedLineHolding(`${KEPT_LOG_DIR}/commands/OpenStream.with-evidence.json`, ["type", "evidence"]),
      recordedLineHolding(`${KEPT_LOG_DIR}/effects/PlanWork.intent.json`, ["kind"]),
    ];

    expect(keptLogFindings(kinds, lines, undefined).map(({ where, problem }) => [where, problem])).toEqual([
      [
        `${KEPT_LOG_DIR}/commands`,
        "No recorded line of the command OpenStream holds its optional field askedIn. Without one, a later change that renames or tightens the field stops reading what boros writes today, and no test fails.",
      ],
      [
        `${KEPT_LOG_DIR}/commands`,
        "No recorded line of the command OpenStream holds its optional field corrects. Without one, a later change that renames or tightens the field stops reading what boros writes today, and no test fails.",
      ],
      [
        `${KEPT_LOG_DIR}/effects`,
        "No recorded line of the effect PlanWork holds its optional field notBefore. Without one, a later change that renames or tightens the field stops reading what boros writes today, and no test fails.",
      ],
    ]);
  });

  it("refuses a recorded line that cannot be read, and does not take it for one that holds a field", () => {
    const kinds = { ...KINDS, events: [{ name: "StreamOpened", optionalKeys: ["corrects"] }] };
    const unread: RecordedLine = { status: "unread", path: RECORDED_LINE, why: "it ends too soon" };
    const lines = [...EVERY_KIND_RECORDED.filter(({ path }) => path !== RECORDED_LINE), unread];

    expect(keptLogFindings(KINDS, lines, undefined)).toEqual([
      {
        rule: "boros/kept-log",
        where: RECORDED_LINE,
        problem: "The check cannot read this recorded line: it ends too soon",
        fix: "If this change adds the file, write it as one document of JSON, in the shape of the other files of its folder. If the file was there before, put it back as it was.",
      },
    ]);
    expect(keptLogFindings(kinds, lines, undefined).map(({ where }) => where)).toEqual([
      RECORDED_LINE,
      `${KEPT_LOG_DIR}/events`,
    ]);
  });

  it.each([
    [`${KEPT_LOG_DIR}/events/StreamOpened.intent-only.json`, "events"],
    [`${KEPT_LOG_DIR}/commands/OpenStream.intent-only.json`, "commands"],
    [`${KEPT_LOG_DIR}/effects/PlanWork.intent.json`, "effects"],
    [`${KEPT_LOG_DIR}/events/StreamOpened.intent-only.txt`, undefined],
    [`${KEPT_LOG_DIR}/events-notes/StreamOpened.intent-only.json`, undefined],
    [`${KEPT_LOG_DIR}/streams/first-delivery.ends.json`, undefined],
    ["docs/events/StreamOpened.intent-only.json", undefined],
  ])("takes %s for a recorded line of the folder %s", (path, folder) => {
    expect(folderOfRecordedLine(path)).toBe(folder);
  });

  it("knows every kind of event, command and effect from the schemas of the kernel", () => {
    const kinds = kindsOfTheLog();
    const events = kinds.events.map(({ name }) => name);
    const commands = kinds.commands.map(({ name }) => name);
    const effects = kinds.effects.map(({ name }) => name);
    expect(events).toContain("StreamOpened");
    expect(events).toContain("ChangeRecorded");
    expect(commands).toContain("OpenStream");
    expect(commands).toContain("RecordChange");
    expect(effects).toContain("PlanWork");
    expect(effects).toContain("Announce");
  });

  it("knows which fields each kind may leave out, those with a default too, and no field it requires", () => {
    const { events, commands, effects } = kindsOfTheLog();

    expect(events).toContainEqual({
      name: "PlanningStarted",
      optionalKeys: ["standsInFor", "policyHash", "borosCommit"],
    });
    expect(events.find(({ name }) => name === "StepRetryGranted")?.optionalKeys).toContain("rescue");
    expect(commands).toContainEqual({ name: "StartWork", optionalKeys: ["held"] });
    expect(effects).toContainEqual({ name: "DiagnoseStep", optionalKeys: ["notBefore", "session"] });
  });
});
