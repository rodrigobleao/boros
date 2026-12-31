import { describe, expect, it } from "vitest";
import { NO_USAGE } from "../../plan/run.ts";
import { StreamEventSchema } from "../../state/events.ts";
import {
  EVERY_FAILURE,
  gatesCouldNotRun,
  type HappenedToStream,
  happenedTo,
  logOfProject,
  setupCouldNotRun,
} from "../../testing/logs-of-project.ts";
import {
  type FailuresToRead,
  FIRST_LINES_COMPARED,
  findCauseSharedByLastFailures,
  isFailureOfSharedCause,
  type SharedCause,
} from "../shared-cause.ts";

const ABORTED = "ended by a signal, with exit code 134\nIt printed nothing.";
const KILLED = "ended by a signal, with exit code 137\nIt printed nothing.";
const COMMIT = "a".repeat(40);

const causeIn = (happened: readonly HappenedToStream[], read: Partial<FailuresToRead> = {}) =>
  findCauseSharedByLastFailures(logOfProject(happened), { ...EVERY_FAILURE, ...read });

const sharedBy = (earlier: string, later: string, gate = "install", firstLines = ABORTED) => ({
  gate,
  firstLines,
  streams: [earlier, later],
});

const SAYERS = [
  { by: "the setup before a run", couldNotRun: setupCouldNotRun },
  { by: "a round of gates", couldNotRun: gatesCouldNotRun },
];
const PAIRS_OF_SAYERS = SAYERS.flatMap((one) => SAYERS.map((other) => ({ one, other })));

describe("the last two failures of a project to run a command", () => {
  it.each(PAIRS_OF_SAYERS)(
    "share a cause when two streams tell it of one command, first by $one.by and then by $other.by",
    ({ one, other }) => {
      const happened = [
        one.couldNotRun("books", "install", ABORTED),
        other.couldNotRun("maps", "install", ABORTED),
      ];
      expect(causeIn(happened)).toEqual(sharedBy("books", "maps"));
    },
  );

  it("give the first lines as the later one printed them, and no line after those", () => {
    const printedFor = (stream: string, pid: number) =>
      [
        "ended by a signal, with exit code 134",
        `cd /data/workspaces/${stream}`,
        `[${pid}] abort at 0x${pid}ff`,
        "",
        "Trace:",
        `line of ${stream} that is not compared`,
      ].join("\n");
    const happened = [
      gatesCouldNotRun("books", "rules", printedFor("books", 71)),
      gatesCouldNotRun("maps", "rules", printedFor("maps", 4_052)),
    ];
    const firstLines =
      "ended by a signal, with exit code 134\ncd /data/workspaces/maps\n[4052] abort at 0x4052ff\n\nTrace:";
    expect(firstLines.split("\n")).toHaveLength(FIRST_LINES_COMPARED);
    expect(causeIn(happened)).toEqual(sharedBy("books", "maps", "rules", firstLines));
  });

  it.each<{ when: string; happened: HappenedToStream[] }>([
    { when: "nothing failed", happened: [happenedTo("books", { type: "StreamResumed" })] },
    { when: "only one failed", happened: [setupCouldNotRun("books", "install", ABORTED)] },
    {
      when: "both are of one stream",
      happened: [
        setupCouldNotRun("books", "install", ABORTED),
        setupCouldNotRun("books", "install", ABORTED),
      ],
    },
    {
      when: "both are of one stream, after one of another",
      happened: [
        setupCouldNotRun("maps", "install", ABORTED),
        setupCouldNotRun("books", "install", ABORTED),
        setupCouldNotRun("books", "install", ABORTED),
      ],
    },
    {
      when: "they are of two commands",
      happened: [gatesCouldNotRun("books", "rules", ABORTED), gatesCouldNotRun("maps", "lint", ABORTED)],
    },
    {
      when: "they begin with other lines",
      happened: [gatesCouldNotRun("books", "rules", ABORTED), gatesCouldNotRun("maps", "rules", KILLED)],
    },
    {
      when: "a failure of another command came between two that are alike",
      happened: [
        gatesCouldNotRun("books", "rules", ABORTED),
        gatesCouldNotRun("notes", "lint", ABORTED),
        gatesCouldNotRun("maps", "rules", ABORTED),
      ],
    },
  ])("share none when $when", ({ happened }) => {
    expect(causeIn(happened)).toBeUndefined();
  });

  it("are the ones that count, whatever failed before them", () => {
    const happened = ["books", "maps", "notes"].map((stream) => gatesCouldNotRun(stream, "rules", ABORTED));
    const another = gatesCouldNotRun("games", "lint", KILLED);
    expect(causeIn([another, ...happened])).toEqual(sharedBy("maps", "notes", "rules"));
  });
});

const PURPOSES = ["step", "change", "integration"];
const REFUSED = { gate: "lint", detail: "1 error" };
const ROUNDS = PURPOSES.flatMap((purpose) => [
  { type: "GatesPassed", purpose },
  { type: "GatesFailed", purpose, ...REFUSED },
  { type: "GatesAskedAgain", purpose, ...REFUSED },
]);
const PASSED_HERE = ["step", "integration"].map((purpose) => ({ type: "ChecksAwaited", purpose }));

const ran = { step: 0, attempt: 1, usage: NO_USAGE };
const RUNS = [
  { type: "RunSucceeded", ...ran, summary: "done" },
  { type: "RunFailed", ...ran, why: "it gave up" },
  { type: "RunWithoutTurn", ...ran, why: "the session could not start" },
  { type: "RunOutOfReach", ...ran, why: "only the commit message is left" },
  { type: "RunPastLimit", ...ran, why: "it took too long", timeWentTo: "model" },
  { type: "RunBlockedOutside", ...ran, why: "every program aborted" },
  { type: "RunPostponed", ...ran, runtime: "agent", until: 5_000, why: "out of quota" },
  { type: "PlaceGiven", ...ran, agentBegan: true },
];

const calledInvalid = (work: string) => ({ type: "RequestCalledInvalid", ...ran, work, why: "no text" });
const SESSIONS_WITH_NO_SETUP = ["planning", "diagnosis", "replanning", "analysis", "review"].map(
  calledInvalid,
);

const OF_NO_COMMAND = [
  { type: "RunStarted", step: 0, attempt: 1, route: { runtime: "agent", model: "small" } },
  { type: "ChecksAwaited", purpose: "change" },
  { type: "StepSealed", step: 0, commit: COMMIT },
  { type: "WorkStopped", usage: NO_USAGE },
  { type: "StreamGivingPlace", step: 0, attempt: 1 },
  { type: "PlaceGiven", step: 0, attempt: 1, agentBegan: false },
  { type: "StreamGivingPlace", work: "review", step: 0, attempt: 1 },
  { type: "PlaceGiven", work: "review", ...ran, agentBegan: true },
  { type: "PlaceGiven", work: "planning", usage: NO_USAGE, agentBegan: true },
  { type: "PlaceTakenAgain", work: "planning", route: { runtime: "agent" } },
  { type: "StreamParked", reason: "could_not_run", detail: "The gate rules could not run." },
  { type: "StreamResumed" },
  { type: "TrunkPassed" },
];

const between = (body: object, couldNotRun = gatesCouldNotRun) => [
  couldNotRun("books", "install", ABORTED),
  happenedTo("notes", body),
  couldNotRun("maps", "install", ABORTED),
];

const OF_THE_SETUP = { setupCommands: new Set(["install"]) };

describe("what came between the last two failures of a project to run a command", () => {
  it("is tried here with every way a run ends", () => {
    const types = StreamEventSchema.options.map((option) => option.shape.type.value);
    const ofRuns = types.filter((type) => /^Run(?!Started)|^PlaceGiven$/.test(type));
    expect(RUNS.map(({ type }) => type).sort()).toEqual(ofRuns.sort());
  });

  it.each([...ROUNDS, ...PASSED_HERE])(
    "shows that the command ran when it is a round: $type, $purpose",
    (round) => {
      expect(causeIn(between(round))).toBeUndefined();
      expect(causeIn(between(round, setupCouldNotRun))).toBeUndefined();
    },
  );

  it.each([...RUNS, calledInvalid("run")])(
    "shows that a setup command ran, and not that a gate did, when it is $type",
    (run) => {
      expect(causeIn(between(run, setupCouldNotRun))).toBeUndefined();
      expect(causeIn(between(run), OF_THE_SETUP)).toBeUndefined();
      expect(causeIn(between(run))).toEqual(sharedBy("books", "maps"));
      expect(causeIn(between(run), { setupCommands: new Set(["fetch"]) })).toEqual(sharedBy("books", "maps"));
    },
  );

  it.each(PAIRS_OF_SAYERS.filter(({ one, other }) => one !== other))(
    "shows that a setup command ran when it is a run, also when the caller does not name it and only one failure tells it is one, first $one.by and then $other.by",
    ({ one, other }) => {
      const happened = [
        one.couldNotRun("books", "install", ABORTED),
        ...RUNS.slice(0, 1).map((run) => happenedTo("notes", run)),
        other.couldNotRun("maps", "install", ABORTED),
      ];
      expect(causeIn(happened)).toBeUndefined();
    },
  );

  it.each([...OF_NO_COMMAND, ...SESSIONS_WITH_NO_SETUP])(
    "shows nothing of the command when it is $type",
    (body) => {
      expect(causeIn(between(body, setupCouldNotRun))).toEqual(sharedBy("books", "maps"));
      expect(causeIn(between(body))).toEqual(sharedBy("books", "maps"));
    },
  );

  it("is not what came right before the earlier one or right after the later one", () => {
    const passed = happenedTo("notes", { type: "GatesPassed", purpose: "step" });
    const failures = between({ type: "StreamResumed" });
    expect(causeIn([passed, ...failures, passed])).toEqual(sharedBy("books", "maps"));
  });
});

describe("the failures that the caller leaves out", () => {
  const failures = ["books", "maps", "notes"].map((stream) => gatesCouldNotRun(stream, "rules", ABORTED));

  it("are those up to a point of the log, itself included", () => {
    expect(causeIn(failures, { afterCursor: 1 })).toEqual(sharedBy("maps", "notes", "rules"));
    expect(causeIn(failures, { afterCursor: 2 })).toBeUndefined();
    expect(causeIn(failures, { afterCursor: 3 })).toBeUndefined();
  });

  it("are those of the streams it names, as if they had not come", () => {
    const without = (...streams: string[]) => ({
      streamsLeftOut: new Set(failures.map(({ stream }) => stream).filter((id) => streams.includes(id))),
    });
    expect(causeIn(failures, without("notes"))).toEqual(sharedBy("books", "maps", "rules"));
    expect(causeIn(failures, without("maps"))).toEqual(sharedBy("books", "notes", "rules"));
    expect(causeIn(failures, without("maps", "notes"))).toBeUndefined();
  });

  it("still leave what else their stream did, which shows that the command ran", () => {
    const happened = between({ type: "GatesPassed", purpose: "step" });
    const streamsLeftOut = new Set([happenedTo("notes", { type: "StreamResumed" }).stream]);
    expect(causeIn(happened, { streamsLeftOut })).toBeUndefined();
  });
});

describe("a failure compared with a cause that two streams shared", () => {
  const detailFor = (stream: string) => `exit code 134\nabort in /ws/${stream}`;
  const [bookFailure, mapFailure] = [
    gatesCouldNotRun("books", "rules", detailFor("books")),
    gatesCouldNotRun("maps", "rules", detailFor("maps")),
  ];
  const cause: SharedCause = {
    gate: "rules",
    firstLines: detailFor("maps"),
    streams: [bookFailure.stream, mapFailure.stream],
  };
  const isOfTheCause = ({ stream, body }: HappenedToStream) =>
    isFailureOfSharedCause({ body, meta: { stream } }, cause);

  it("is of it when it is one of the two, or that of a third stream that begins alike, told by either event", () => {
    expect(causeIn([bookFailure, mapFailure])).toEqual(cause);
    expect(isOfTheCause(bookFailure)).toBe(true);
    expect(isOfTheCause(mapFailure)).toBe(true);
    expect(isOfTheCause(gatesCouldNotRun("notes", "rules", detailFor("notes")))).toBe(true);
    expect(isOfTheCause(setupCouldNotRun("notes", "rules", detailFor("notes")))).toBe(true);
  });

  it("is not of it when it is of another command, begins otherwise or is no failure to run", () => {
    expect(isOfTheCause(gatesCouldNotRun("notes", "lint", detailFor("notes")))).toBe(false);
    expect(isOfTheCause(gatesCouldNotRun("notes", "rules", ABORTED))).toBe(false);
    const refused = { type: "GatesFailed", purpose: "step", gate: "rules", detail: detailFor("notes") };
    expect(isOfTheCause(happenedTo("notes", refused))).toBe(false);
  });
});
