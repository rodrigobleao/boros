import { z } from "zod";
import { BacklogLane, Card, type CardStatus } from "./domain";
import { type EventName, type Priority, Role, RuntimeId, Tier } from "./settings";

export const COMMANDS = [
  "bite",
  "eat",
  "shed",
  "evolve",
  "strike",
  "milk",
  "rattle",
  "bask",
  "hatch",
  "coil",
] as const;
export const Command = z.enum(COMMANDS);
export type Command = z.infer<typeof Command>;

export const SESSION_KINDS = ["head", "global", "fang", "chew", "rescue"] as const;
export const SessionKind = z.enum(SESSION_KINDS);
export type SessionKind = z.infer<typeof SessionKind>;

export const SESSION_STATES = ["running", "waiting_user", "basked", "ended"] as const;
export const SessionState = z.enum(SESSION_STATES);
export type SessionState = z.infer<typeof SessionState>;

/** The combination the heart builds from the recommended options and puts first in every group. */
export const ALL_RECOMMENDED = "All recommended";

const Line = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .regex(/^[^\r\n]*$/, "must be a single line");

const QuestionId = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, "use letters, digits, '-' or '_' (at most 64)");

/** Position of an option in its question's list, starting at 0. */
const OptionIndex = z.number().int().min(0);

export const QuestionOption = z.strictObject({
  label: Line,
  detail: z.string().trim().min(1).max(2_000).optional(),
});
export type QuestionOption = z.infer<typeof QuestionOption>;

export const InterviewQuestion = z.strictObject({
  id: QuestionId,
  text: z.string().trim().min(1).max(2_000),
  options: z.array(QuestionOption).min(2).max(4),
  recommended: OptionIndex,
  /** Why the recommended option. */
  reason: Line,
});
export type InterviewQuestion = z.infer<typeof InterviewQuestion>;

/** A named set of answers, offered to fill in several questions at once. It may cover only some of them. */
export const QuestionCombination = z.strictObject({
  name: Line,
  answers: z
    .record(QuestionId, OptionIndex)
    .refine((a) => Object.keys(a).length > 0, "answer at least one question"),
});
export type QuestionCombination = z.infer<typeof QuestionCombination>;

const groupShape = { title: Line, questions: z.array(InterviewQuestion).min(1).max(10) };

/** A group as an AI writes it: at most two combinations of its own. */
const EmittedGroup = z.strictObject({
  ...groupShape,
  combinations: z.array(QuestionCombination).max(2).default([]),
});

/** A group as a chat message carries it: "All recommended" first, then the emitted combinations. */
export const QuestionGroup = z.strictObject({
  ...groupShape,
  combinations: z.array(QuestionCombination).min(1).max(3),
});
export type QuestionGroup = z.infer<typeof QuestionGroup>;

/** The content of a ```boros-questions block (ADR 0021). */
export const InterviewQuestions = z
  .strictObject({ groups: z.array(EmittedGroup).min(1) })
  .superRefine(({ groups }, ctx) => {
    const seen = new Set<string>();
    groups.forEach((group, g) => {
      const options = new Map<string, number>();
      group.questions.forEach((q, i) => {
        const path = ["groups", g, "questions", i];
        if (seen.has(q.id))
          ctx.addIssue({
            code: "custom",
            path: [...path, "id"],
            message: `question id "${q.id}" is repeated`,
          });
        seen.add(q.id);
        options.set(q.id, q.options.length);
        if (q.recommended >= q.options.length)
          ctx.addIssue({
            code: "custom",
            path: [...path, "recommended"],
            message: `question "${q.id}" has no option ${q.recommended}`,
          });
      });
      const names = new Set([ALL_RECOMMENDED]);
      group.combinations.forEach((combination, c) => {
        const path = ["groups", g, "combinations", c];
        if (names.has(combination.name))
          ctx.addIssue({
            code: "custom",
            path: [...path, "name"],
            message: `combination name "${combination.name}" is already taken`,
          });
        names.add(combination.name);
        for (const [id, index] of Object.entries(combination.answers)) {
          const count = options.get(id);
          if (count === undefined)
            ctx.addIssue({
              code: "custom",
              path: [...path, "answers", id],
              message: `the group has no question "${id}"`,
            });
          else if (index >= count)
            ctx.addIssue({
              code: "custom",
              path: [...path, "answers", id],
              message: `question "${id}" has no option ${index}`,
            });
        }
      });
    });
  });
export type InterviewQuestions = z.infer<typeof InterviewQuestions>;

export const ChatMessage = z.object({
  id: z.string(),
  sessionId: z.string(),
  role: z.enum(["user", "assistant", "system", "tool"]),
  text: z.string(),
  at: z.string(),
  /** Parsed by the heart from a head message's ```boros-questions block; never stored (ADR 0021). */
  questions: z.array(QuestionGroup).optional(),
});
export type ChatMessage = z.infer<typeof ChatMessage>;

export const SessionInfo = z.object({
  id: z.string(),
  project: z.string().nullable(),
  kind: SessionKind,
  state: SessionState,
  title: z.string(),
  cardId: z.string().nullable(),
  runtime: RuntimeId,
  tier: Tier,
  role: Role,
  costUsd: z.number(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
});
export type SessionInfo = z.infer<typeof SessionInfo>;

/**
 * One quota window of a runtime, in a vendor-neutral shape: Claude's 5-hour and weekly limits, Codex's primary
 * and secondary limits, or any other runtime's, as long as the runtime reports them.
 */
export const UsageWindow = z.object({
  usedPct: z.number().nullable(),
  resetsAt: z.string().nullable(),
  /** Length of the window, when the runtime says it (e.g. 300 for a 5-hour window). */
  minutes: z.number().nullable(),
});
export const UsageSnapshot = z.object({
  runtime: RuntimeId,
  /** The short rolling window Feast plans around. */
  session: UsageWindow,
  weekly: UsageWindow,
  source: z.enum(["runtime", "estimate", "unknown"]),
  at: z.string(),
});
export type UsageSnapshot = z.infer<typeof UsageSnapshot>;

/** Headings that structure a card's issue body: inside a description they would rewrite other sections. */
const ISSUE_HEADINGS = ["## Description", "## Acceptance criteria"];

/**
 * What the user may edit on a card (POST /api/cards/:project/:id/edit). Which of these a card accepts depends on its
 * status, checked by the heart: `lane` only in the backlog, `tokenBudget` and `priorityCritical` only in Ready.
 */
export const EditCardRequest = z
  .strictObject({
    title: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[^\r\n]*$/, "must be a single line")
      .optional(),
    description: z
      .string()
      .trim()
      .min(1)
      .max(8_000)
      .refine((d) => !ISSUE_HEADINGS.some((h) => d.includes(h)), {
        message: `must not contain the headings ${ISSUE_HEADINGS.join(" or ")}`,
      })
      .optional(),
    lane: BacklogLane.optional(),
    tokenBudget: Card.shape.tokenBudget.optional(),
    priorityCritical: z.boolean().optional(),
  })
  .refine((r) => Object.values(r).some((v) => v !== undefined), "give at least one field to edit");
export type EditCardRequest = z.infer<typeof EditCardRequest>;

/** Client -> heart */
export const ClientMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("chat.send"), sessionId: z.string(), text: z.string().min(1) }),
  z.object({
    type: z.literal("command"),
    project: z.string().nullable(),
    command: Command,
    arg: z.string().optional(),
  }),
  z.object({ type: z.literal("session.interrupt"), sessionId: z.string() }),
  z.object({
    type: z.literal("session.switch_model"),
    sessionId: z.string(),
    runtime: RuntimeId,
    tier: Tier,
  }),
  z.object({ type: z.literal("subscribe"), project: z.string().nullable() }),
]);
export type ClientMessage = z.infer<typeof ClientMessage>;

/** Heart -> client */
export type ServerMessage =
  | { type: "chat.message"; message: ChatMessage }
  | { type: "chat.delta"; sessionId: string; messageId: string; text: string }
  | { type: "session.updated"; session: SessionInfo }
  | { type: "card.updated"; project: string; cardId: string; status: CardStatus }
  /** The list of actions waiting for the user changed: fetch the state again. */
  | { type: "actions.updated" }
  | { type: "usage.updated"; usage: UsageSnapshot }
  | { type: "feast.updated"; feast: FeastState }
  | { type: "notification"; event: EventName; priority: Priority; title: string; body: string; url?: string }
  | { type: "error"; message: string };

export interface FeastProject {
  project: string;
  share: number;
  actualShare: number;
  costUsd: number;
  running: string[];
  state: "eating" | "paused" | "idle";
}

export interface FeastState {
  projects: FeastProject[];
  agentsRunning: number;
  agentsAllowed: number;
  limitedBy: string | null;
  alwaysFeasting: {
    enabled: boolean;
    todayWeAreFeasting: boolean;
    nextStartAt: string | null;
    reason: string;
  };
}

/**
 * A write to a path agents cannot write themselves (skills, agents, commands, hooks). A fang asks for it, the
 * heart validates it, and only after the user's biometric approval writes it into the card's worktree.
 */
export const WRITE_REQUEST_KINDS = ["prey", "content"] as const;
export const WriteRequestKind = z.enum(WRITE_REQUEST_KINDS);
export type WriteRequestKind = z.infer<typeof WriteRequestKind>;

export const WriteRequestFile = z.object({
  /** Relative to the root of the card's repository. */
  path: z.string().min(1),
  /** Null when the file does not exist yet. */
  current: z.string().nullable(),
  proposed: z.string(),
});
export type WriteRequestFile = z.infer<typeof WriteRequestFile>;

export const WriteRequest = z.object({
  id: z.string(),
  project: z.string(),
  card: z.string(),
  /** "prey": files the heart read from the prey itself. "content": files authored by the fang. */
  kind: WriteRequestKind,
  /** What the user is told about the origin, e.g. "identical to testing@1.0.0". */
  label: z.string(),
  /** Prey copies only: `<item>@<version>`. */
  item: z.string().optional(),
  files: z.array(WriteRequestFile).min(1),
  /** Unified diff of every file against the worktree, as the user reviews it (truncated when very long). */
  diff: z.string(),
});
export type WriteRequest = z.infer<typeof WriteRequest>;
