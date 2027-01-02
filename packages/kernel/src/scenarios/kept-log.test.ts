import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { EffectSchema, effectsAfter } from "../effects/effects.ts";
import { EventMetaSchema } from "../envelope/event.ts";
import { evolve } from "../evolve/evolve.ts";
import { StreamCommandSchema } from "../state/commands.ts";
import { StreamEventSchema } from "../state/events.ts";
import { findJobsToldStuckInRound, isEventOfRemoteChecks } from "../state/events-beside-work.ts";
import { ABSENT, type StreamState } from "../state/state.ts";
import { storedEffect, storedEvent } from "../state/stored.ts";
import { plan, policy, TEST_POLICY } from "../testing/arbitraries.ts";
import { start, told } from "../testing/telling.ts";
import { walk } from "../testing/walk.ts";

declare global {
  interface ImportMeta {
    glob(
      pattern: string,
      options: { eager: true; import: "default"; query?: string },
    ): Record<string, unknown>;
  }
}

const RECORDED_EVENTS = import.meta.glob("../testing/kept-log/events/*", {
  eager: true,
  import: "default",
});
const RECORDED_COMMANDS = import.meta.glob("../testing/kept-log/commands/*", {
  eager: true,
  import: "default",
});
const RECORDED_EFFECTS = import.meta.glob("../testing/kept-log/effects/*", {
  eager: true,
  import: "default",
});
const KEPT_STREAMS = import.meta.glob("../testing/kept-log/streams/*.jsonl", {
  eager: true,
  import: "default",
  query: "?raw",
});
const ENDINGS_OF_KEPT_STREAMS = import.meta.glob("../testing/kept-log/streams/*.ends.json", {
  eager: true,
  import: "default",
});

const NAME_OF_A_RECORDED_LINE = /^(?<kind>[A-Z][A-Za-z]+)\.[a-z0-9]+(?:-[a-z0-9]+)*\.json$/;
const STREAM_FILE_ENDING = ".jsonl";
const ENDING_FILE_ENDING = ".ends.json";

function fileNameOf(path: string): string {
  return path.split("/").at(-1) ?? "";
}

function kindNamedByFileOf(path: string): string | undefined {
  return NAME_OF_A_RECORDED_LINE.exec(fileNameOf(path))?.groups?.["kind"];
}

function streamNamedByFileOf(path: string, ending: string): string {
  return fileNameOf(path).slice(0, -ending.length);
}

function isEveryWrittenFieldStillRead(written: unknown, read: unknown): boolean {
  if (Array.isArray(written)) {
    return (
      Array.isArray(read) &&
      read.length === written.length &&
      written.every((item, place) => isEveryWrittenFieldStillRead(item, read[place]))
    );
  }
  if (typeof written === "object" && written !== null) {
    if (typeof read !== "object" || read === null) return false;
    return Object.entries(written).every(([field, inner]) =>
      isEveryWrittenFieldStillRead(inner, Object(read)[field]),
    );
  }
  return read !== undefined;
}

const EVENT_TYPES = StreamEventSchema.options.map((option) => option.shape.type.value);
const COMMAND_TYPES = StreamCommandSchema.options.map((option) => option.shape.type.value);
const EFFECT_KINDS = EffectSchema.options.map((option) => option.shape.kind.value);

function kindsWithoutRecordedLine(kinds: readonly string[], recorded: Record<string, unknown>): string[] {
  const named = new Set(Object.keys(recorded).map(kindNamedByFileOf));
  return kinds.filter((kind) => !named.has(kind));
}

function readStoredEventThroughReader(line: unknown) {
  const { meta, body } = Object(line);
  return {
    meta: EventMetaSchema.parse(meta),
    body: StreamEventSchema.parse(storedEvent(body)),
    written: body,
  };
}

function readKeptStream(text: unknown) {
  return String(text)
    .trimEnd()
    .split("\n")
    .map((line) => readStoredEventThroughReader(JSON.parse(line)));
}

describe("the kept log", () => {
  it("reads every recorded event, envelope and body, as the kind its name says, with none of its fields lost", () => {
    expect(Object.keys(RECORDED_EVENTS).length).toBeGreaterThan(0);
    for (const [path, line] of Object.entries(RECORDED_EVENTS)) {
      const { body, written } = readStoredEventThroughReader(line);
      expect(body.type, path).toBe(kindNamedByFileOf(path));
      expect(isEveryWrittenFieldStillRead(written, body), path).toBe(true);
    }
  });

  it("reads every recorded command as the kind its name says, with none of its fields lost", () => {
    expect(Object.keys(RECORDED_COMMANDS).length).toBeGreaterThan(0);
    for (const [path, written] of Object.entries(RECORDED_COMMANDS)) {
      const command = StreamCommandSchema.parse(written);
      expect(command.type, path).toBe(kindNamedByFileOf(path));
      expect(isEveryWrittenFieldStillRead(written, command), path).toBe(true);
    }
  });

  it("reads every recorded effect through the reader, as the kind its name says, with none of its fields lost", () => {
    expect(Object.keys(RECORDED_EFFECTS).length).toBeGreaterThan(0);
    for (const [path, written] of Object.entries(RECORDED_EFFECTS)) {
      const effect = EffectSchema.parse(storedEffect(written));
      expect(effect.kind, path).toBe(kindNamedByFileOf(path));
      expect(isEveryWrittenFieldStillRead(written, effect), path).toBe(true);
    }
  });

  it("holds a recorded line of every kind of event, command and effect", () => {
    expect(kindsWithoutRecordedLine(EVENT_TYPES, RECORDED_EVENTS)).toEqual([]);
    expect(kindsWithoutRecordedLine(COMMAND_TYPES, RECORDED_COMMANDS)).toEqual([]);
    expect(kindsWithoutRecordedLine(EFFECT_KINDS, RECORDED_EFFECTS)).toEqual([]);
  });

  it("keeps the status that each whole stream ended in, and no ending without its stream", () => {
    const kept = Object.keys(KEPT_STREAMS).map((path) => streamNamedByFileOf(path, STREAM_FILE_ENDING));
    const ended = Object.keys(ENDINGS_OF_KEPT_STREAMS).map((path) =>
      streamNamedByFileOf(path, ENDING_FILE_ENDING),
    );
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.sort()).toEqual(ended.sort());
  });

  it("replays every whole stream, one stream in order, to the status it ended in", () => {
    for (const [path, text] of Object.entries(KEPT_STREAMS)) {
      const lines = readKeptStream(text);
      expect(new Set(lines.map(({ meta }) => meta.stream)).size, path).toBe(1);
      expect(
        lines.map(({ meta }) => meta.sequence),
        path,
      ).toEqual(lines.map((_, place) => place + 1));
      for (const { written, body } of lines) {
        expect(isEveryWrittenFieldStillRead(written, body), path).toBe(true);
      }
      const state: StreamState = lines.map(({ body }) => body).reduce(evolve, ABSENT);
      const ending = Object(ENDINGS_OF_KEPT_STREAMS[path.replace(STREAM_FILE_ENDING, ENDING_FILE_ENDING)]);
      expect(state.status, path).toBe(ending.status);
    }
  });

  it("folds to what moved in a stream though no event of it was written for that", () => {
    const kept = readKeptStream(KEPT_STREAMS["../testing/kept-log/streams/climbed-and-resumed.jsonl"]);
    const upToTheMerge = kept.map(({ body }) => body).filter(({ type }) => type !== "StreamMerged");
    const steps = [
      { step: 0, title: "Store the price in cents" },
      { step: 1, title: "Convert where the price is read" },
    ];
    expect(upToTheMerge.reduce(evolve, ABSENT)).toMatchObject({
      status: "integrating",
      movement: {
        moved: { steps, findings: [], checks: ["tests"] },
        movedSinceAnyAnalyst: {
          steps,
          findings: [],
          checks: ["tests"],
          refusals: [{ kind: "gate", gate: "tests", step: 1, lines: [] }],
        },
        openFindings: [],
        refusals: [],
      },
    });
  });

  it("has no round told stuck in a stream whose log tells of none, as every one written before the event", () => {
    const rounds = Object.values(KEPT_STREAMS).flatMap((text) => {
      const kept = readKeptStream(text);
      if (kept.some(({ body }) => body.type === "ChecksToldStuck")) return [];
      const sent = kept.flatMap(({ body }) => (body.type === "ChecksSent" ? [body.round] : []));
      return sent.map((round) => findJobsToldStuckInRound(kept, round));
    });
    expect(rounds.length).toBeGreaterThan(0);
    expect(rounds.filter((toldStuck) => toldStuck !== undefined)).toEqual([]);
  });

  it("has the jobs of a round told stuck from when its log tells it until it says that they went on", () => {
    const kept = readKeptStream(KEPT_STREAMS["../testing/kept-log/streams/told-stuck-and-went-on.jsonl"]);
    const jobsAfterEach = kept.flatMap(({ body }, place) =>
      isEventOfRemoteChecks(body)
        ? [findJobsToldStuckInRound(kept.slice(0, place + 1), body.round)?.stuckJobs]
        : [],
    );
    const ofStep = [undefined, ["verify"], undefined];
    const ofWholeChange = [undefined, ["verify"], ["verify", "static"], undefined, ["static"], undefined];
    expect(jobsAfterEach).toEqual([...ofStep, ...ofWholeChange]);
  });

  it("has the analyst of a stream that it ended asked before any run, when the older log that took it up says no order", () => {
    const kept = readKeptStream(
      KEPT_STREAMS["../testing/kept-log/streams/ended-by-its-analyst-and-taken-up.jsonl"],
    ).map(({ body }) => body);
    const takenUp = kept.findIndex(({ type }) => type === "StreamResumed");
    const ready = kept.slice(0, takenUp + 1).reduce(evolve, ABSENT);
    expect(ready).toMatchObject({ status: "ready", allSealed: true });
    const { spentMicroUsd, forecast } = Object(kept[takenUp + 1]);
    expect(told(TEST_POLICY, ready, start).events).toMatchObject([
      { type: "AnalystAsked", spentMicroUsd, forecast },
    ]);
  });

  it("goes back to the commit it had when a joining is undone, and enters at the head of one that was approved", () => {
    const path = "../testing/kept-log/streams/two-clashes-joined-and-one-undone.jsonl";
    const kept = readKeptStream(KEPT_STREAMS[path]).map(({ body }) => body);
    const statesAfter = (type: string) =>
      kept.flatMap((body, place) =>
        body.type === type ? [kept.slice(0, place + 1).reduce(evolve, ABSENT)] : [],
      );
    const [firstHead, secondHead] = ["b".repeat(40), "e".repeat(40)];
    expect(statesAfter("ClashJoined")).toMatchObject([
      { status: "reverifying", head: firstHead, joined: { from: "a".repeat(40) } },
      { status: "reverifying", head: secondHead, joined: { from: "c".repeat(40) } },
    ]);
    expect(statesAfter("JoiningUndone")).toMatchObject([{ status: "integrating", head: "a".repeat(40) }]);
    expect(kept.slice(0, -1).reduce(evolve, ABSENT)).toMatchObject({
      status: "integrating",
      head: secondHead,
    });
  });

  it("holds no path of a machine and no address of mail", () => {
    const everything = JSON.stringify([
      RECORDED_EVENTS,
      RECORDED_COMMANDS,
      RECORDED_EFFECTS,
      KEPT_STREAMS,
      ENDINGS_OF_KEPT_STREAMS,
    ]);
    expect(everything).not.toMatch(/\/Users\/|\/home\/|[A-Za-z]:\\\\|@[A-Za-z0-9-]+\.[A-Za-z]/);
  });
});

describe("the reader of what the store keeps", () => {
  it("hands every event and effect that today's code writes to its schema as it is", async () => {
    await fc.assert(
      fc.property(plan, policy, fc.array(fc.nat(), { maxLength: 60 }), (steps, limits, picks) => {
        for (const turn of walk(steps, limits, picks, true)) {
          for (const event of turn.events) expect(StreamEventSchema.parse(storedEvent(event))).toEqual(event);
          for (const effect of effectsAfter(turn.before, turn.events).effects) {
            expect(EffectSchema.parse(storedEffect(effect))).toEqual(effect);
          }
        }
      }),
    );
  });
});
