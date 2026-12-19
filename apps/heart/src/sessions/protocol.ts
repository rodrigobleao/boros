import {
  Acceptance,
  AnalysisType,
  BacklogLane,
  CARD_REF,
  Card,
  CardPriority,
  CardRank,
  type ChatMessage,
  Confidence,
  CreateSpecHeadAction,
  DoorType,
  EditCardRequest,
  fileSafeCardRef,
  HEART_ACTION_SCHEMAS,
  InterviewQuestions,
  MemoryName,
  MemoryType,
  ModelOverride,
  OPERATOR_ACTION_SCHEMAS,
  type QuestionGroup,
  Reference,
  ReversalCost,
  Risk,
  RunCommandAction,
  type SessionKind,
  WriteScope,
} from "@boros/shared";
import { z } from "zod";
import { resolveScopeIds } from "../scheduler/implied-scope";

/**
 * Agents talk back to the heart with fenced JSON blocks at the end of a message. Executors report their
 * outcome (`boros-report`); reviewers give a verdict (`boros-verdict`); heads request privileged actions
 * that only the heart may perform (`boros-action`), validated here before anything happens, and ask the user
 * structured interview questions (`boros-questions`, ADR 0021).
 */
function lastFence(text: string, fence: string): string | null {
  const re = new RegExp(`\`\`\`${fence}\\s*\\n([\\s\\S]*?)\\n\`\`\``, "g");
  let m: RegExpExecArray | null;
  let last: string | null = null;
  // biome-ignore lint/suspicious/noAssignInExpressions: standard regex iteration
  while ((m = re.exec(text)) !== null) last = m[1] ?? null;
  return last;
}

function lastBlock(text: string, fence: string): unknown | null {
  const last = lastFence(text, fence);
  if (!last) return null;
  try {
    return JSON.parse(last);
  } catch {
    return null;
  }
}

/**
 * A lesson learned while working on a card (decision: two levels). "project" lessons are kept by the heart and
 * added to the project's `.claude/rules/lessons/<area>.md` (or `general.md`) by a periodic lessons pull request
 * (FIX-64, HEART-178), never by the card's own PR; "general" lessons become a proposal for the boros prey, tagged
 * with the stacks they apply to.
 * A plain string is a project lesson.
 */
export const Lesson = z.union([
  z.string().transform((text) => ({ text, scope: "project" as const, applies: [] as string[] })),
  z.object({
    text: z.string().min(1),
    scope: z.enum(["project", "general"]).default("project"),
    applies: z.array(z.string()).default([]),
  }),
]);
export type Lesson = z.infer<typeof Lesson>;

const PreyCopy = z.strictObject({
  prey: z.string().regex(/^[a-z0-9][a-z0-9-]*@\d+\.\d+\.\d+$/, "<item>@<version>"),
});
const AuthoredFiles = z.strictObject({
  files: z
    .array(z.strictObject({ path: z.string().min(1).max(500), content: z.string().max(200_000) }))
    .min(1)
    .max(50),
});

/** What a fang asks the heart to write in a protected path: a prey copy, or files it authored. */
export const WriteAsk = z.union([PreyCopy, AuthoredFiles]);
export type WriteAsk = z.infer<typeof WriteAsk>;

/**
 * What a finding is, as its fang sees it (HEART-108): a `bug` (wrong behaviour, a failing or flaky test, a broken
 * build), `docs` (documentation that drifted from the code) or `cleanup` (dead code, a lint warning, naming).
 */
export const FindingKind = z.enum(["bug", "docs", "cleanup"]);
export type FindingKind = z.infer<typeof FindingKind>;

/**
 * A problem the fang found outside its card's write scope: the heart turns it into a card (FIX-N), or records a small
 * one (docs, cleanup) in the sweep ledger. An unknown `kind` is dropped rather than voiding the finding.
 */
export const Finding = z.object({
  title: z.string().trim().min(1).max(120),
  /** One file of the card's repository, relative to its root. */
  path: z.string().trim().min(1).max(300),
  detail: z.string().trim().min(1).max(2_000),
  kind: FindingKind.optional().catch(undefined),
});
export type Finding = z.infer<typeof Finding>;

/**
 * What a bug reported mid-run (status report_bug) stops: nothing ("none", a plain follow-up), the reporting card
 * ("card") or every card ("everything"). A bug that stops anything is a critical fix, based on the default branch.
 */
export const BugBlocks = z.enum(["none", "card", "everything"]);
export type BugBlocks = z.infer<typeof BugBlocks>;

/**
 * What a sweep card's fang did with one sweep item (HEART-125): `done` (fixed in a commit naming `sweep #<item>`),
 * `obsolete` (no longer true), `promoted` (too big for a sweep: a card of its own) or `failed` (back to the ledger).
 * Obsolete and promoted items need their reason.
 */
export const SweepOutcome = z
  .object({
    item: z.number().int().positive(),
    hunks: z.array(z.number().int().positive()).min(1).max(500).optional(),
    outcome: z.enum(["done", "obsolete", "promoted", "failed"]),
    reason: z.string().trim().max(1_000).optional(),
  })
  .refine((o) => (o.outcome !== "obsolete" && o.outcome !== "promoted") || (o.reason ?? "") !== "", {
    message: "an obsolete or promoted item needs its reason",
  });
export type SweepOutcome = z.infer<typeof SweepOutcome>;

/** A report's sweep outcomes, validated one by one: a bad entry is dropped (its item counts as unreported). */
export function sweepOutcomes(reported: unknown[] | undefined): SweepOutcome[] {
  return (reported ?? []).flatMap((o) => {
    const r = SweepOutcome.safeParse(o);
    return r.success ? [r.data] : [];
  });
}

/** An earlier review finding's number, as agents write it: `3` or `"F3"`. */
const FindingRef = z.union([
  z.number().int().positive(),
  z
    .string()
    .trim()
    .regex(/^F?[1-9]\d*$/i)
    .transform((s) => Number(s.replace(/^f/i, ""))),
]);

/** A fang's disagreement with a review finding (HEART-103): the next review decides it. */
export const FindingDispute = z.object({
  finding: FindingRef,
  why: z
    .string()
    .trim()
    .min(1)
    .transform((s) => s.slice(0, 2_000)),
});
export type FindingDispute = z.infer<typeof FindingDispute>;

export const FangReport = z.object({
  status: z.enum(["done", "blocked", "needs_decision", "research_request", "write_request", "report_bug"]),
  summary: z.string(),
  decisions: z.array(z.string()).default([]),
  lessons: z.array(Lesson).default([]),
  question: z.string().optional(),
  options: z.array(z.string()).optional(),
  recommendation: z.string().optional(),
  commitMessage: z.string().optional(),
  /**
   * With status done: which test covers each acceptance criterion (HEART-115). Checked entry by entry against the tree
   * (pipeline/proof.ts), so a bad one never voids the report; absent from an older brain.
   */
  criteria: z.unknown().optional(),
  /**
   * With status done and no changes: the default branch already meets the card, with the evidence for every criterion
   * (FIX-176). Validated separately (pipeline/runner/run.ts): a bad claim is no claim, never a voided report.
   */
  alreadyDone: z.unknown().optional(),
  /** Only with status "write_request". Validated separately, so a bad one is answered with the reason. */
  write: z.unknown().optional(),
  /** With status needs_decision: paths the fang asks to add to its write scope. Only the user's tap adds them. */
  scope: z.array(z.unknown()).max(10).optional(),
  /** Problems outside the card's scope. Validated one by one: a bad finding never voids the report. */
  findings: z.array(z.unknown()).max(20).default([]),
  /**
   * With needs_decision: the question is the irreversible final step of a one-way door, so only the user answers it
   * (ADR 0025). Without it, the heart researches the question and decides provisionally.
   */
  irreversible: z.boolean().optional(),
  /** With needs_decision or research_request: a short kebab-case label of what the decision is about. */
  kind: z.string().optional(),
  /**
   * With report_bug or blocked: what the bugs in `findings` stop. Absent: nothing. On a blocked report, anything but
   * "none" says the card waits for the cards that track them (FIX-218).
   */
  blocks: BugBlocks.optional(),
  /** With status blocked: ids of the cards this one waits for. Unknown ones are ignored (FIX-218). */
  waitFor: z.array(z.unknown()).max(20).optional().catch(undefined),
  /** After a review: findings the fang says are wrong (FindingDispute), validated one by one. */
  disputes: z.array(z.unknown()).max(20).optional().catch(undefined),
  /** On a sweep card: what became of each sweep item (SweepOutcome), validated one by one. */
  sweep: z.array(z.unknown()).max(100).optional(),
});
export type FangReport = z.infer<typeof FangReport>;

/**
 * How much a review finding weighs (ADR 0048): `blocking` sends the card back to its fang once the heart and the
 * verifier accept it; a `nit` is posted on the pull request; `pre_existing` (a problem the change did not add)
 * becomes a follow-up card.
 */
export const FindingSeverity = z.enum(["blocking", "nit", "pre_existing"]);
export type FindingSeverity = z.infer<typeof FindingSeverity>;

/**
 * A finding's text field: trimmed and cut to `max` characters. Too long or not text never rejects the verdict: a
 * reviewer quoting long evidence must still reach the verifier (ADR 0048).
 */
const optionalText = (max: number) =>
  z
    .string()
    .optional()
    .catch(undefined)
    .transform((t) => t?.trim().slice(0, max).trim() || undefined);

/**
 * What a review finding is about (boros#1279). `correctness`, `security` and `acceptance` (a criterion not met or not
 * tested) are essential: they block on every round. The others (`docs`, `tests` beyond the criteria, `refactor`,
 * `style`) block only on a pull request's first review; later rounds defer new ones to the sweep ledger.
 */
export const FindingClass = z.enum([
  "correctness",
  "security",
  "acceptance",
  "docs",
  "tests",
  "refactor",
  "style",
]);
export type FindingClass = z.infer<typeof FindingClass>;

/**
 * A finding as reviewers write it. A plain string is a legacy finding: read as a nit, it never starts a round.
 * An object without a severity is blocking; `evidence` (the code it saw) or `rule` (the rule it breaks) supports it.
 */
export interface ReviewFinding {
  severity: FindingSeverity;
  /** What it is about; absent or unknown, the heart treats it as essential. */
  class?: FindingClass;
  summary: string;
  file?: string;
  line?: string;
  rule?: string;
  evidence?: string;
  /** The finding of an earlier round this one is about (HEART-103). */
  previous?: number;
  /** With `previous` naming a resolved finding: the code broke again. */
  regressed?: boolean;
}

const VerdictFinding = z.union([
  z
    .string()
    .trim()
    .min(1)
    .transform((summary): ReviewFinding => ({ severity: "nit", summary: summary.slice(0, 2_000) })),
  z
    .looseObject({
      severity: FindingSeverity.default("blocking").catch("blocking"),
      class: FindingClass.optional().catch(undefined),
      file: optionalText(300),
      line: z.union([z.number(), z.string()]).optional().catch(undefined),
      rule: optionalText(1_000),
      summary: optionalText(2_000),
      evidence: optionalText(4_000),
      previous: FindingRef.optional().catch(undefined),
      regressed: z.boolean().optional().catch(undefined),
    })
    .transform(
      ({
        severity,
        class: kind,
        file,
        line,
        rule,
        summary,
        evidence,
        previous,
        regressed,
        ...rest
      }): ReviewFinding => ({
        severity,
        ...(kind ? { class: kind } : {}),
        // An object with no summary keeps what it said, read as JSON.
        summary: summary ?? JSON.stringify(rest).slice(0, 2_000),
        ...(file ? { file } : {}),
        ...(line !== undefined && String(line).trim() ? { line: String(line).trim() } : {}),
        ...(rule ? { rule } : {}),
        ...(evidence ? { evidence } : {}),
        ...(previous !== undefined ? { previous } : {}),
        ...(regressed ? { regressed } : {}),
      }),
    ),
]);

/** A finding in one line: `file:line: summary (rule)`. */
export function findingText(f: ReviewFinding): string {
  const where = f.file ? `${f.file}${f.line !== undefined ? `:${f.line}` : ""}: ` : "";
  const why = f.rule ? ` (${f.rule})` : "";
  return `${where}${f.summary}${why}`;
}

/** What the reviewer found of one finding of an earlier round (HEART-103). */
const PreviousFinding = z.object({
  finding: FindingRef,
  state: z.enum(["resolved", "open"]),
});

export const ChewVerdict = z.object({
  verdict: z.enum(["approve", "changes"]),
  /** Read one by one: an empty or unreadable finding is dropped, never the whole verdict. */
  findings: z
    .array(z.unknown())
    .default([])
    .transform((items) =>
      items.flatMap((item) => {
        const read = VerdictFinding.safeParse(item);
        return read.success ? [read.data] : [];
      }),
    ),
  /** The state of each earlier round's finding, read one by one like the findings. */
  previous: z
    .array(z.unknown())
    .optional()
    .catch(undefined)
    .transform((items) =>
      items?.flatMap((item) => {
        const read = PreviousFinding.safeParse(item);
        return read.success ? [read.data] : [];
      }),
    ),
});
export type ChewVerdict = z.infer<typeof ChewVerdict>;

/** A new card's id: a placeholder (`WEB-?1`) the heart replaces; a number is kept only while it is free. */
const NewCardId = z.union([Card.shape.id, z.string().regex(/^[A-Z][A-Z0-9]*-\?[A-Za-z0-9]+$/)]);
const PLACEHOLDERS = /\b[A-Z][A-Z0-9]*-\?[A-Za-z0-9]+/g;

const ReadyNewCard = Card.omit({
  project: true,
  status: true,
  createdAt: true,
  issue: true,
  backlog: true,
}).extend({
  id: NewCardId,
  // No defaults: the heart derives the card's priority from whichever was given (withPriorityChange).
  priority: CardPriority.optional(),
  rank: CardRank.optional(),
  /** @deprecated give `priority`. */
  priorityCritical: z.boolean().optional(),
  writeScope: WriteScope,
  acceptance: Acceptance,
});

const Description = z.string().trim().min(1).max(8_000);

/** A backlog card (ADR 0020): a reminder written without an interview. The rest comes when it is promoted. */
const BacklogNewCard = z.object({
  id: NewCardId,
  title: Card.shape.title,
  repo: Card.shape.repo,
  type: Card.shape.type,
  description: Description,
  backlog: BacklogLane,
  priority: CardPriority.optional(),
  rank: CardRank.optional(),
});
export type BacklogNewCard = z.infer<typeof BacklogNewCard>;
export type ReadyNewCard = z.infer<typeof ReadyNewCard>;

/** A card to create: in the backlog when it names a lane (`backlog`), otherwise ready and complete. */
const NewCard = z.unknown().transform((value, ctx): BacklogNewCard | ReadyNewCard => {
  const backlog = typeof value === "object" && value !== null && "backlog" in value;
  const r = (backlog ? BacklogNewCard : ReadyNewCard).safeParse(value);
  if (r.success) return r.data;
  for (const issue of r.error.issues)
    ctx.addIssue({ code: "custom", message: issue.message, path: issue.path, input: value });
  return z.NEVER;
});

const CardId = Card.shape.id;
/**
 * The card a head action acts on, as the head may write it: `#12`, `repo#12` or an old `AREA-N` id. The heart resolves
 * it to the card's own id before the action runs (HEART-152).
 */
const CardRefField = z.string().trim().regex(CARD_REF, "#12, repo#12 or an old AREA-N id");

/**
 * What promote_card gives a backlog card to make it Ready: what the interview decided. Absent lists keep the
 * card's own; repo, type and id never change.
 */
export const PromoteFields = z.strictObject({
  writeScope: WriteScope,
  acceptance: Acceptance,
  tokenBudget: Card.shape.tokenBudget,
  risk: Risk,
  title: Card.shape.title.optional(),
  description: Description.optional(),
  version: Card.shape.version.optional(),
  priority: CardPriority.optional(),
  rank: CardRank.optional(),
  /** @deprecated give `priority`. */
  priorityCritical: z.boolean().optional(),
  skills: Card.shape.skills.optional(),
  dependsOn: Card.shape.dependsOn.optional(),
  consumes: Card.shape.consumes.optional(),
  produces: Card.shape.produces.optional(),
  references: z.array(Reference).optional(),
});
export type PromoteFields = z.infer<typeof PromoteFields>;

/** Why a blocked card is retried (head action and endpoint). */
export const RetryReason = z.string().min(1).max(2_000);

/** A card's version as update_card sets it (HEART-156): one word, such as `v0.4`, the milestone of its issue. */
export const CardVersion = z.string().trim().min(1).max(64).regex(/^\S+$/, "one word, such as v0.4");

/**
 * What update_card may change: title, description (replaced, or added to with descriptionAppend), criteria, dependencies, contracts, scope, budget, priority and a
 * backlog card's lane, so a wrong field is fixed on the same card and issue, never by cancelling and recreating it.
 * Never the risk, repo or type. Which of these a card takes depends on its status, checked by the heart.
 */
export const CardChanges = z
  .strictObject({
    // The same rules as the user's own edits: one line, and no heading that would split the issue body.
    title: EditCardRequest.shape.title,
    description: EditCardRequest.shape.description,
    // Added after the current description, which the head need not know (FIX-93).
    descriptionAppend: EditCardRequest.shape.description,
    acceptance: Acceptance.optional(),
    dependsOn: Card.shape.dependsOn.optional(),
    consumes: Card.shape.consumes.optional(),
    produces: Card.shape.produces.optional(),
    writeScope: WriteScope.optional(),
    tokenBudget: Card.shape.tokenBudget.optional(),
    priority: EditCardRequest.shape.priority,
    rank: EditCardRequest.shape.rank,
    /** @deprecated give `priority`. */
    priorityCritical: EditCardRequest.shape.priorityCritical,
    lane: EditCardRequest.shape.lane,
    /** The card's version, its issue's milestone (HEART-156): which release it belongs to. */
    version: CardVersion.optional(),
    /** The model the card's fang runs on (UI-52): a pin, or null to remove it. Given alone, on a backlog or Ready card. */
    modelOverride: ModelOverride.nullable().optional(),
  })
  .refine((c) => Object.keys(c).length > 0, "give at least one change")
  .refine(
    (c) => c.modelOverride === undefined || Object.keys(c).length === 1,
    "give modelOverride alone, without other changes",
  )
  .refine(
    (c) => c.description === undefined || c.descriptionAppend === undefined,
    "give description or descriptionAppend, not both",
  )
  .refine(
    (c) => c.priority === undefined || c.priorityCritical === undefined,
    "give priority or priorityCritical, not both",
  );
export type CardChanges = z.infer<typeof CardChanges>;

/**
 * Head actions that always wait for the user's tap: an adoption opens a pull request in the project. Every card
 * action runs at once and is audited in the digest, where the user can undo it (ADR 0026).
 */
export const TAP_ACTIONS = ["adopt_items"] as const;

/** Whether a head action waits for the user's tap (ADR 0026): a command the head only offers does too. */
export function needsTap(action: HeadAction): boolean {
  if (action.action === "run_command") return action.offer;
  return (TAP_ACTIONS as readonly string[]).includes(action.action);
}

/** The commands the heart runs, each with the only options it takes; anything else is a message for the head. */
const TYPED_COMMANDS = [
  /^(eat|bask|rattle|resume)$/i,
  /^(bite)(?:[ \t]+(#?[a-z][a-z0-9]*-\d+))?$/i,
  /^(lick)[ \t]+(all(?:[ \t]+(?:near-term|long-term))?|stop)$/i,
];

/**
 * The command a chat message is, when it is nothing but the command (`lick <ID>` is an interview, for the head). A
 * sentence that starts with a command word, such as a question about it, is not one.
 */
export function typedCommand(
  text: string,
): { command: "eat" | "bite" | "bask" | "rattle" | "resume" | "lick"; arg: string | undefined } | null {
  for (const pattern of TYPED_COMMANDS) {
    const m = pattern.exec(text.trim());
    if (!m) continue;
    const command = m[1]?.toLowerCase() as "eat" | "bite" | "bask" | "rattle" | "resume" | "lick";
    return { command, arg: m[2] };
  }
  return null;
}

export const HeadAction = z.discriminatedUnion("action", [
  /** Run a command the user asked for in words, or offer it with a run button. */
  RunCommandAction,
  z.object({
    action: z.literal("create_cards"),
    /** Only "boros": proposals for the boros prey (milk, general lessons) from any project's chat. */
    project: z.string().optional(),
    cards: z.array(NewCard).min(1),
  }),
  /**
   * Write a request as a Spec Kit spec, one per repository it changes (ADR 0036): each is committed through a docs
   * pull request, and one card per phase of its tasks.md is created at once, waiting for that pull request.
   */
  CreateSpecHeadAction,
  /**
   * Start an analysis session (HEART-83): its own chat of this project, on the planning role, that reads boros's data
   * and ends with a boros-analysis report. It changes nothing by itself; the user applies its proposals one by one.
   */
  z.strictObject({
    action: z.literal("analyze"),
    type: AnalysisType,
    /** Only a global chat names it; a project's chat analyses its own project. */
    project: z.string().optional(),
  }),
  /** Clone a repository at a commit (read-only) so the head can study it for strike or milk. */
  z.object({
    action: z.literal("fetch_reference"),
    github: z.string().regex(/^[\w.-]+\/[\w.-]+$/, "owner/repo"),
    ref: z.string().default("HEAD"),
  }),
  z.object({
    action: z.literal("release"),
    version: z.string().regex(/^v\d+\.\d+\.\d+$/),
    notes: z.string(),
  }),
  z.object({
    action: z.literal("create_project"),
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
    name: z.string(),
    repos: z
      .array(
        z.object({
          name: z.string(),
          description: z.string(),
          /** Initial AGENTS.md agreed in the interview; CLAUDE.md imports it. */
          agents: z.string().optional(),
        }),
      )
      .min(1),
  }),
  /** Answer a fang that waits for the user (needs_decision, research_request). Needs a tap. */
  z.object({
    action: z.literal("reply_fang"),
    card: CardRefField,
    text: z.string().min(1).max(8_000),
  }),
  /**
   * Answer a card's reviewer (chew) that waits for an answer (a boros-question, HEART-156), as reply_fang answers a
   * fang. Refused when no reviewer of the card waits. Runs at once; a reply stays sent, so it is listed without undo.
   */
  z.object({
    action: z.literal("reply_reviewer"),
    card: CardRefField,
    text: z.string().min(1).max(8_000),
  }),
  /** Cancel a card that is not done; a running one stops at its next step. Needs a tap. */
  z.object({
    action: z.literal("cancel_card"),
    card: CardRefField,
    reason: z.string().min(1).max(2_000),
  }),
  /** Close an unfinished card as done: its fix is already on the default branch, in `commit`. */
  z.object({
    action: z.literal("close_card"),
    card: CardId,
    commit: z.string().regex(/^[0-9a-f]{7,40}$/, "a commit SHA (7 to 40 hex characters)"),
    reason: z.string().min(1).max(2_000),
  }),
  /**
   * Run a blocked card again from its existing branch and pull request. `from: "scratch"` is the explicit restart
   * from scratch: its pull request is closed with a comment and the next run starts a new branch.
   */
  z.object({
    action: z.literal("retry_card"),
    card: CardRefField,
    reason: RetryReason,
    from: z.enum(["branch", "scratch"]).optional(),
    /** What the fang must do differently this time (HEART-156): its retry brief carries it next to the reason. */
    instruction: z.string().trim().min(1).max(4_000).optional(),
  }),
  /** Change a card that is not done; the issue is rewritten and a running card picks it up. Needs a tap. */
  z.object({
    action: z.literal("update_card"),
    card: CardRefField,
    reason: z.string().min(1).max(2_000),
    changes: CardChanges,
  }),
  /** Move a backlog card to Ready with the fields the interview decided; the issue is rewritten. Needs a tap. */
  z.object({
    action: z.literal("promote_card"),
    card: CardRefField,
    fields: PromoteFields,
  }),
  /**
   * Set the priority (and rank, when given) of several backlog or Ready cards at once (HEART-136): every issue is
   * rewritten and one undo entry restores them all. An unknown, done, cancelled or running card refuses the whole action.
   */
  z.object({
    action: z.literal("set_priority"),
    cards: z
      .array(z.object({ card: CardId, priority: CardPriority, rank: CardRank.optional() }))
      .min(1)
      .max(50)
      .refine((cards) => new Set(cards.map((c) => c.card)).size === cards.length, "each card at most once"),
    reason: z.string().min(1).max(2_000),
  }),
  /** End a backlog card's interview without promoting it: the card stays in the backlog, with why (FIX-51). */
  z.object({
    action: z.literal("keep_card"),
    card: CardId,
    reason: z.string().min(1).max(2_000),
  }),
  /** Copy prey items, unchanged, in one pull request without agents (ADR 0016). Needs a tap. */
  z.object({
    action: z.literal("adopt_items"),
    /** The project's repository; the first one when absent. */
    repo: z.string().optional(),
    items: z
      .array(z.string().regex(/^[a-z0-9][a-z0-9-]*@\d+\.\d+\.\d+$/, "<item>@<version>"))
      .min(1)
      .max(20),
  }),
  /** Propose a rescue session (ADR 0014) for what cards cannot fix. Needs Face ID. */
  z.object({
    action: z.literal("start_rescue"),
    goal: z.string().min(1).max(4_000),
  }),
  z.object({
    action: z.literal("register_project"),
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
    name: z.string(),
    repos: z.array(z.object({ name: z.string(), path: z.string(), github: z.string() })).min(1),
  }),
  /**
   * Operator actions (ADR 0043, HEART-77): eat, bite, bask, resume_quota and the lick all queue's pause, resume,
   * skip and requeue. Each runs at once on the same command path as the CLI and the UI, and is audited in the digest.
   */
  ...OPERATOR_ACTION_SCHEMAS,
  /**
   * Heart actions (HEART-157): restart_heart, update_heart, run_doctor and set_setting act on the heart itself, at
   * once and without Face ID; each is audited in the digest with its reason.
   */
  ...HEART_ACTION_SCHEMAS,
  /**
   * Head memory: remember a durable statement, update an item or forget one. Each runs at once, is audited in the
   * digest and undone from there. `scope` defaults to this chat's project (the global chat's own is global).
   */
  z.strictObject({
    action: z.literal("remember"),
    name: MemoryName,
    description: z.string().trim().min(1).max(300),
    type: MemoryType,
    body: z.string().trim().min(1).max(4_000),
    scope: z.enum(["global", "project"]).optional(),
  }),
  z.strictObject({
    action: z.literal("update"),
    name: MemoryName,
    description: z.string().trim().min(1).max(300).optional(),
    type: MemoryType.optional(),
    body: z.string().trim().min(1).max(4_000).optional(),
    scope: z.enum(["global", "project"]).optional(),
  }),
  z.strictObject({
    action: z.literal("forget"),
    name: MemoryName,
    scope: z.enum(["global", "project"]).optional(),
  }),
]);
export type HeadAction = z.infer<typeof HeadAction>;

/** The card fields that name other cards, in a dependency list or in prose. */
interface CardRefs {
  title?: string;
  description?: string;
  descriptionAppend?: string;
  acceptance?: string[];
  dependsOn?: string[];
  writeScope?: string[];
}

/**
 * The same fields with the ids the heart assigned: `ids` maps what the head wrote to the final id. Dependencies
 * follow every entry; the write scope the file-safe form of each id; prose only placeholders, since a number in a text may mean the card that already has it.
 */
export function resolveCardRefs<T extends CardRefs>(fields: T, ids: ReadonlyMap<string, string>): T {
  const prose = (text: string): string => resolveProse(text, ids);
  const { title, description, descriptionAppend, acceptance, dependsOn, writeScope } = fields;
  return {
    ...fields,
    ...(title !== undefined && { title: prose(title) }),
    ...(description !== undefined && { description: prose(description) }),
    ...(descriptionAppend !== undefined && { descriptionAppend: prose(descriptionAppend) }),
    ...(acceptance && { acceptance: acceptance.map(prose) }),
    ...(dependsOn && { dependsOn: dependsOn.map((d) => ids.get(d) ?? d) }),
    ...(writeScope && { writeScope: resolveScopeIds(writeScope, fileSafeIds(ids)) }),
  };
}

function fileSafeIds(ids: ReadonlyMap<string, string>): Map<string, string> {
  return new Map([...ids].map(([from, to]) => [from, fileSafeCardRef(to)]));
}

function resolveProse(text: string, ids: ReadonlyMap<string, string>): string {
  return text.replace(PLACEHOLDERS, (p) => ids.get(p) ?? p);
}

/** A card action that follows a create_cards in the same message may name its cards by their placeholders. */
export function resolveActionRefs(action: HeadAction, ids: ReadonlyMap<string, string>): HeadAction {
  if (action.action === "update_card")
    return {
      ...action,
      reason: resolveProse(action.reason, ids),
      changes: resolveCardRefs(action.changes, ids),
    };
  if (action.action === "cancel_card" || action.action === "keep_card")
    return { ...action, reason: resolveProse(action.reason, ids) };
  if (action.action === "promote_card") return { ...action, fields: resolveCardRefs(action.fields, ids) };
  if (action.action === "set_priority")
    return {
      ...action,
      reason: resolveProse(action.reason, ids),
      cards: action.cards.map((c) => ({ ...c, card: ids.get(c.card) ?? c.card })),
    };
  return action;
}

/** The cards one action of a message is about, to tell which of the others depend on it. */
export interface ActionCards {
  /** The cards it creates or changes. */
  changes: string[];
  /** Every card id or placeholder it names, in any field. */
  names: string[];
}

const CARD_MENTION = /(?<![\w-])[A-Z][A-Z0-9]*-(?:\d+|\?[A-Za-z0-9]+)/g;

export function namedCards(text: string): string[] {
  return [...new Set(text.match(CARD_MENTION) ?? [])];
}

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null) return [];
  return Object.values(value).flatMap(strings);
}

export function actionCards(action: HeadAction): ActionCards {
  // A command changes no card's fields: the card a bite names is only one it depends on.
  const changes =
    action.action === "create_cards"
      ? action.cards.map((c) => c.id)
      : action.action === "set_priority"
        ? action.cards.map((c) => c.card)
        : action.action !== "run_command" && "card" in action
          ? [action.card]
          : [];
  // A cancel's reason only explains it: a card it mentions there is not one the cancel depends on (FIX-242).
  if (action.action === "cancel_card") return { changes, names: [action.card] };
  return { changes, names: namedCards(strings(action).join("\n")) };
}

/**
 * Whether an action of a message must not run because an earlier one failed: it names a card the failed one was to
 * create or change, or it cancels a card the failed one names (what that card holds may not have moved yet). A card
 * named only in a cancel's reason is no dependency.
 */
export function dependsOnFailed(action: HeadAction, cards: ActionCards, failed: ActionCards): boolean {
  if (failed.changes.some((id) => cards.names.includes(id))) return true;
  return action.action === "cancel_card" && failed.names.includes(action.card);
}

export function parseFangReport(text: string): FangReport | null {
  const r = FangReport.safeParse(lastBlock(text, "boros-report"));
  return r.success ? r.data : null;
}

/** A fang's judgement of its findings against the open cards: for each finding (1-based), the card it repeats. */
export const DuplicatesJudgement = z.object({
  findings: z.array(
    z.object({ finding: z.number().int().min(1), duplicateOf: z.string().trim().min(1).nullable() }),
  ),
});
export type DuplicatesJudgement = z.infer<typeof DuplicatesJudgement>;

export function parseDuplicates(text: string): DuplicatesJudgement | null {
  const r = DuplicatesJudgement.safeParse(lastBlock(text, "boros-duplicates"));
  return r.success ? r.data : null;
}

/** A finding on its way to a follow-up card, with the open card its fang judged it repeats, if any. */
export type FollowUp = Finding & { duplicateOf?: string };

/** What a research session answers (ADR 0025), in its last ```boros-decision block. */
export const ResearchAnswer = z.object({
  kind: z.string().optional(),
  question: z.string().trim().min(1).max(4_000).optional(),
  options: z.array(z.string().trim().min(1).max(2_000)).min(2).max(6),
  choice: z.string().trim().min(1).max(2_000),
  rationale: z.string().trim().min(1).max(8_000),
  sources: z.array(z.string().trim().min(1).max(2_000)).max(20).default([]),
  confidence: Confidence,
  reversalCost: ReversalCost,
  door: DoorType,
});
export type ResearchAnswer = z.infer<typeof ResearchAnswer>;

export function parseResearch(text: string): ResearchAnswer | null {
  const r = ResearchAnswer.safeParse(lastBlock(text, "boros-decision"));
  return r.success ? r.data : null;
}

/** One question's verdict from the judge (brain/protocols/judge.md), in its last ```boros-judgement block. */
const JudgedId = z.string().trim().min(1).max(64);
export const JudgeAnswer = z.discriminatedUnion("verdict", [
  /** Answered directly: stored as a provisional decision. */
  z.object({
    id: JudgedId,
    verdict: z.literal("decide"),
    choice: z.string().trim().min(1).max(2_000),
    rationale: z.string().trim().min(1).max(8_000),
    confidence: Confidence,
    reversalCost: ReversalCost,
    door: DoorType,
  }),
  /** Needs current sources: a research session decides it. */
  z.object({ id: JudgedId, verdict: z.literal("research"), why: z.string().trim().max(2_000).default("") }),
  /** Refused: the fang must go on without what it asked for. */
  z.object({ id: JudgedId, verdict: z.literal("deny"), why: z.string().trim().min(1).max(2_000) }),
  /** An irreducible action (credentials, payments, deleting data, publishing outside): only the user answers. */
  z.object({ id: JudgedId, verdict: z.literal("user"), why: z.string().trim().max(2_000).default("") }),
]);
export type JudgeAnswer = z.infer<typeof JudgeAnswer>;

/** The judge's answers, validated one by one: a bad answer never voids the others. Null without a block. */
export function parseJudgement(text: string): JudgeAnswer[] | null {
  const block = lastBlock(text, "boros-judgement");
  if (!block || typeof block !== "object" || !("answers" in block) || !Array.isArray(block.answers))
    return null;
  return block.answers.flatMap((a: unknown) => {
    const r = JudgeAnswer.safeParse(a);
    return r.success ? [r.data] : [];
  });
}

export function parseVerdict(text: string): ChewVerdict | null {
  const r = ChewVerdict.safeParse(lastBlock(text, "boros-verdict"));
  return r.success ? r.data : null;
}

/** A reviewer's question (HEART-156): what it must know before it can give its verdict. */
export const ReviewerQuestion = z.object({ question: z.string().trim().min(1).max(4_000) });

/**
 * The question a reviewer asked instead of its verdict, in its last ```boros-question block. Null when it gave a
 * verdict (the verdict wins) or asked nothing readable.
 */
export function parseReviewerQuestion(text: string): string | null {
  if (parseVerdict(text)) return null;
  const r = ReviewerQuestion.safeParse(lastBlock(text, "boros-question"));
  return r.success ? r.data.question : null;
}

/** The verifier's answer (brain/protocols/verify.md): whether each numbered blocking finding holds in the code. */
export const Verification = z.object({
  findings: z
    .array(
      z.object({
        finding: z.number().int().min(1),
        confirmed: z.boolean(),
        why: z.string().trim().max(2_000).default(""),
      }),
    )
    .max(50),
});
export type Verification = z.infer<typeof Verification>;

export function parseVerification(text: string): Verification | null {
  const r = Verification.safeParse(lastBlock(text, "boros-verification"));
  return r.success ? r.data : null;
}

function describeIssues(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
}

function invalidJson(e: unknown): string {
  return `invalid JSON: ${e instanceof Error ? e.message : String(e)}`;
}

/**
 * The question groups of a message's last `boros-questions` block. Null without a block; `error` names what is
 * wrong with an invalid one.
 */
export function parseQuestions(text: string): { groups: QuestionGroup[] } | { error: string } | null {
  const block = lastFence(text, "boros-questions");
  if (block === null) return null;
  let json: unknown;
  try {
    json = JSON.parse(block);
  } catch (e) {
    return { error: invalidJson(e) };
  }
  const r = InterviewQuestions.safeParse(json);
  return r.success ? { groups: r.data.groups } : { error: describeIssues(r.error) };
}

/** A chat message as clients receive it: a head's valid questions block is added as `questions`. */
export function withQuestions(message: ChatMessage, kind: SessionKind | undefined): ChatMessage {
  if (message.role !== "assistant" || (kind !== "head" && kind !== "global")) return message;
  const parsed = parseQuestions(message.text);
  return parsed && "groups" in parsed ? { ...message, questions: parsed.groups } : message;
}

export function parseActions(text: string): { actions: HeadAction[]; errors: string[] } {
  const re = /```boros-action\s*\n([\s\S]*?)\n```/g;
  const actions: HeadAction[] = [];
  const errors: string[] = [];
  let m: RegExpExecArray | null;
  // biome-ignore lint/suspicious/noAssignInExpressions: standard regex iteration
  while ((m = re.exec(text)) !== null) {
    try {
      const r = HeadAction.safeParse(JSON.parse(m[1] ?? ""));
      if (r.success) actions.push(r.data);
      else errors.push(describeIssues(r.error));
    } catch (e) {
      errors.push(invalidJson(e));
    }
  }
  return { actions, errors };
}
