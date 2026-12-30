import {
  EffectIdSchema,
  InstantSchema,
  MAX_INTENT_CHARS,
  RouteSchema,
  RunUsageSchema,
  SessionRefSchema,
  StreamIdSchema,
} from "@boros/kernel";
import { z } from "zod";
import { PART_OF_BOROS_JSON_SCHEMA, PartOfBorosAnswerSchema } from "./part-of-boros-answer.ts";
import { foldPathName, HOME_AS_WRITTEN_IN_PATH, listNamesOfPath, type PlacesOfPaths } from "./path-names.ts";
import { FetchesSchema } from "./run-fetches.ts";

/**
 * What crosses the line between boros and whatever carries out a run. A run may happen in another
 * process, so the request and the report are data with a schema, never objects with behavior.
 */

const MAX_PATH_CHARS = 1_000;
const MAX_LISTED = 200;

/** The longest name a host can have. */
const MAX_DOMAIN_CHARS = 253;

// why: a review brief may hold every part at its own limit, and a request with a longer one never starts; held by "parses as a run request with what differs from the approved change as long as it may be, after a clash or none"
const MAX_BRIEF_CHARS_BESIDE_INTENT = 310_000;

// why: an intent is never cut, so the longest one takes no room from any other part of a brief; held by "parses as a run request with every part of it as long as it may be"
export const MAX_BRIEF_CHARS = MAX_BRIEF_CHARS_BESIDE_INTENT + MAX_INTENT_CHARS;

/** What a runtime says about how a run ended. It is clipped again before it becomes an event. */
export const MAX_ENDING_CHARS = 10_000;

const PathSchema = z.string().min(1).max(MAX_PATH_CHARS);

const EndingTextSchema = z.string().max(MAX_ENDING_CHARS);

/**
 * What an effect is called outside the store: its stream and its own id. A run or a round of gates
 * that is asked for twice carries the same name both times, so whoever carries it out can tell.
 */
export const EffectRefSchema = z.object({ stream: StreamIdSchema, id: EffectIdSchema }).readonly();
export type EffectRef = z.infer<typeof EffectRefSchema>;

/** Whether one of two paths is the other, or holds it somewhere below. */
export function overlap(one: string, other: string): boolean {
  const [first, second] = [one, other].map((path) => path.replace(/\/+$/, ""));
  if (first === undefined || second === undefined) return false;
  return first === second || first.startsWith(`${second}/`) || second.startsWith(`${first}/`);
}

type Reading = { readonly readablePaths: readonly string[]; readonly deniedReadPaths: readonly string[] };

/**
 * A path that may be read would open again whatever it holds, and a runtime lets what is opened win
 * over what is denied. So it may neither hold a path that may never be read nor lie in one.
 */
function opensNothingDenied({ readablePaths, deniedReadPaths }: Reading): boolean {
  return readablePaths.every((readable) => !deniedReadPaths.some((denied) => overlap(readable, denied)));
}

/**
 * What the work of an agent may touch, whatever the vendor of its runtime. Each runtime turns this
 * into its own sandbox. The workspace of the run is always writable and is not listed here.
 */
const IsolationShapeSchema = z
  .strictObject({
    /** Folders a run may write besides its workspace, such as the cache of a package manager. */
    writablePaths: z.array(PathSchema).max(MAX_LISTED).default([]),
    /**
     * Folders outside the workspace that the commands of a run may read. A runtime that keeps its
     * agent from reading outside the workspace also hides the tools of the machine that live under
     * the home of its user: they can still be run, and nothing can look at them, so whatever looks
     * for a tool before it runs one finds another, or none.
     */
    readablePaths: z.array(PathSchema).max(MAX_LISTED).default([]),
    /** Files and folders a run may never read: keys, tokens, the database of boros. */
    deniedReadPaths: z.array(PathSchema).max(MAX_LISTED).default([]),
    /**
     * Folders that nothing a run starts may write, whatever else it may: the repository that its
     * workspace belongs to. Whoever can write there can move the trunk without a gate or a review.
     */
    protectedPaths: z.array(PathSchema).max(MAX_LISTED).default([]),
    /** Hosts a run may reach besides those its own runtime needs. */
    allowedDomains: z.array(z.string().min(1).max(MAX_DOMAIN_CHARS)).max(MAX_LISTED).default([]),
    /**
     * Whether what a run starts may use the ports of this machine. Tests that start a server of
     * their own need it. On Linux a sandbox has a network of its own, where a port is always there
     * to use and is not one of the machine, so this changes nothing there. Anywhere else it lets
     * the code of a run listen on any port, where whoever reaches this machine can call it, and
     * call every service that listens on this machine.
     */
    localPorts: z.boolean().default(false),
    /**
     * Whether the commands of the gates are held to the same limits. They run what an agent wrote,
     * so they are, unless boros itself already runs somewhere that is isolated as a whole.
     */
    gates: z.enum(["sandboxed", "open"]).default("sandboxed"),
  })
  .refine(opensNothingDenied, {
    path: ["readablePaths"],
    message: "A path that a run may read holds, or lies in, one that no run may read.",
  });

type PlacesOfMachine = PlacesOfPaths & { readonly repositories: readonly string[] };

function explainWritablePathsThatOpenClosed(
  { writablePaths, deniedReadPaths, protectedPaths }: z.infer<typeof IsolationShapeSchema>,
  machine: PlacesOfMachine,
): string[] {
  const { home, repositories } = machine;
  const closed = [
    ...deniedReadPaths.map((path) => ({ path, rule: "no run may read" })),
    ...[...protectedPaths, ...repositories].map((path) => ({ path, rule: "no run may write" })),
  ];
  return writablePaths.flatMap((writable) => {
    const names = listNamesOfPath(writable, machine);
    if (names.some((name) => `${foldPathName(home, home)}/`.startsWith(`${name}/`)))
      return [`${writable} cannot be opened to write: it is, or holds, the home of the user, ${home}.`];
    const opened = closed.find(({ path }) =>
      listNamesOfPath(path, machine).some((shut) => names.some((name) => overlap(name, shut))),
    );
    if (opened === undefined) return [];
    return [
      `${writable} cannot be opened to write: it is, holds or lies in ${opened.path}, which ${opened.rule}.`,
    ];
  });
}

export function isolationSchemaOnMachine(machine: PlacesOfMachine) {
  return IsolationShapeSchema.check(({ value, issues }) => {
    const input = value.writablePaths;
    for (const message of explainWritablePathsThatOpenClosed(value, machine))
      issues.push({ code: "custom", path: ["writablePaths"], input, message });
  }).readonly();
}

export const IsolationSchema = isolationSchemaOnMachine({
  home: HOME_AS_WRITTEN_IN_PATH,
  foldersRelativePathsStartIn: [],
  repositories: [],
});
export type Isolation = z.infer<typeof IsolationSchema>;

/** What the agent is told: `opening` to a session that starts now, `followUp` to one picked up again. */
export const BriefSchema = z
  .object({
    opening: z.string().min(1).max(MAX_BRIEF_CHARS),
    followUp: z.string().min(1).max(MAX_BRIEF_CHARS).optional(),
  })
  .readonly();
export type Brief = z.infer<typeof BriefSchema>;

export const RunLimitsSchema = z
  .object({ costUsd: z.number().positive(), timeoutMs: z.number().int().positive() })
  .readonly();
export type RunLimits = z.infer<typeof RunLimitsSchema>;

/** What a run is for. A runtime with a model needs only the brief; logs and stand-ins read this. */
export const RunPurposeSchema = z.enum([
  "plan",
  "implement",
  "review",
  "propose",
  "diagnose",
  "replan",
  "analyze",
  "interview",
  "research",
]);

export const RunRequestSchema = z
  .object({
    run: EffectRefSchema,
    purpose: RunPurposeSchema.default("implement"),
    workspace: z.object({ stream: StreamIdSchema, path: PathSchema }).readonly(),
    step: z.number().int().nonnegative(),
    attempt: z.number().int().positive(),
    route: RouteSchema,
    /** The step as it was planned. A runtime without a model reads this instead of the brief. */
    instructions: z.string().min(1),
    brief: BriefSchema,
    /** The session of the last run of the step, when there is one to pick up. */
    session: SessionRefSchema.optional(),
    limits: RunLimitsSchema,
    isolation: IsolationSchema,
    /** Variables of the project that the agent gets on top of what its runtime passes on. */
    environment: z.record(z.string(), z.string()).default({}),
    /**
     * Whether the run may change its workspace. One that only reads, such as a review, may not. The
     * request must say it: left out, it would give a run write access that nobody chose.
     */
    access: z.enum(["write", "read", "web"]),
    /** The JSON Schema that the answer of the agent is held to. */
    answer: z.record(z.string(), z.unknown()),
  })
  .refine(({ purpose, access }) => purpose !== "interview" || access === "read", {
    path: ["access"],
    message: "An interview may not write: ask for it with the access `read`.",
  })
  .refine(({ purpose, access }) => purpose !== "research" || access === "web", {
    path: ["access"],
    message: "Research reaches the web and nothing else: ask for it with the access `web`.",
  })
  .refine(({ purpose, access }) => access !== "web" || purpose === "research", {
    path: ["access"],
    message: "Only research may reach the web: ask for this run with the access `write` or `read`.",
  })
  .readonly();
export type RunRequest = z.infer<typeof RunRequestSchema>;

/**
 * How a run ended, as its runtime tells it. `answered` carries what the agent answered, in the
 * shape that was asked: what the answer means is for the application to read, not for the runtime.
 * `postponed` means the runtime could not take the work, with the instant it takes work again when
 * the runtime knows it. `unopened` says why: the program of the runtime could not be started, or it
 * ended before it said anything, and `why` is what the system said. Without it, the runtime opened
 * and refused the work, as it does when it is out of quota. `model` says that only that model of the
 * runtime is held, spelled as the route of the request spells it, while its other models still take
 * work. Without it, the whole runtime is held.
 */
export const RunEndingSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("answered"), answer: z.unknown() }),
  z.object({ kind: z.literal("failed"), why: EndingTextSchema, cause: z.literal("time_limit").optional() }),
  z.object({
    kind: z.literal("postponed"),
    why: EndingTextSchema,
    until: InstantSchema.optional(),
    unopened: z.literal(true).optional(),
    model: RouteSchema.unwrap().shape.model,
    modelMissing: z.literal(true).optional(),
  }),
  z.object({ kind: z.literal("invalid_request"), why: EndingTextSchema }),
]);
export type RunEnding = z.infer<typeof RunEndingSchema>;

export const RunReportSchema = z
  .object({
    ending: RunEndingSchema,
    usage: RunUsageSchema,
    session: SessionRefSchema.optional(),
    fetched: FetchesSchema.optional(),
  })
  .readonly();
export type RunReport = z.infer<typeof RunReportSchema>;

export function hasReasonKeptElsewhere(finding: { readonly reasonKeptIn?: string | undefined }): boolean {
  return finding.reasonKeptIn !== undefined && finding.reasonKeptIn.trim() !== "";
}

/**
 * What a reviewer answers. The findings are read leniently and cut to size afterwards: a review
 * that found problems must not be lost because it wrote too much about one of them. An approval
 * that names problems contradicts itself, and would lose them: it is refused like any answer that
 * is not what was asked, so the reviewer is asked again.
 */
export const ReviewVerdictSchema = z
  .object({
    verdict: z.enum(["approve", "reject"]),
    findings: z
      .array(
        z.object({
          path: z.string().min(1),
          line: z.number().int().positive().optional(),
          problem: z.string().min(1),
          evidence: z.string().min(1),
          reasonKeptIn: z.string().optional(),
          stepAgainstRule: z.number().optional(),
          needsCurrentTrunk: z.boolean().optional(),
          partOfBoros: PartOfBorosAnswerSchema,
        }),
      )
      .default([]),
  })
  .refine((answer) => answer.verdict === "reject" || answer.findings.every(hasReasonKeptElsewhere), {
    path: ["findings"],
    message:
      "An approval lists no findings but ones that fill reasonKeptIn: answer reject with the others, or approve without them",
  });
export type ReviewVerdict = z.infer<typeof ReviewVerdictSchema>;

export const REVIEW_VERDICT_JSON_SCHEMA = {
  type: "object",
  properties: {
    verdict: {
      type: "string",
      enum: ["approve", "reject"],
      description:
        "approve when you found no problem that has evidence, with no finding but one that fills reasonKeptIn; reject otherwise",
    },
    findings: {
      type: "array",
      description:
        "One entry for each problem. Empty when you approve, but for one that fills reasonKeptIn: an approval that lists any other is refused.",
      items: {
        type: "object",
        properties: {
          path: { type: "string", description: "The file, as a path from the root of the repository" },
          line: { type: "integer", description: "The line, when the problem is at one" },
          problem: { type: "string", description: "What is wrong, in one or two sentences" },
          evidence: {
            type: "string",
            description:
              "What shows it: a command you ran and what it printed, or the lines that contradict each other",
          },
          reasonKeptIn: {
            type: "string",
            description:
              "Only for a comment that the change deleted: where its reason is kept now, as the path of the test, of the file with the `// why:` line or of the document. A finding that fills this is not held against the change. Leave it out when the reason is lost, and for every other problem",
          },
          stepAgainstRule: {
            type: "integer",
            description:
              "Only for a finding against the plan: the number, as the steps are listed, of the step that asks for what a rule of the repository forbids. Leave it out for every other problem",
          },
          needsCurrentTrunk: {
            type: "boolean",
            description:
              "Only for a problem whose repair needs something that the trunk holds now and the commit this change started from does not, such as a file that entered since: true. boros puts the work on the trunk as it is now only when a finding says so. Leave it out for every other problem",
          },
          partOfBoros: PART_OF_BOROS_JSON_SCHEMA,
        },
        required: ["path", "problem", "evidence"],
        additionalProperties: false,
      },
    },
  },
  required: ["verdict", "findings"],
  additionalProperties: false,
} as const;
