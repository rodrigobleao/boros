import { z } from "zod";
import { ratio } from "./fields";

/**
 * A rule of implied write scope (FIX-229): a scope entry `when` matches, and no `except` glob does, also writes the
 * files of `add`. Their templates take `{card}` (the card's id), `{dir}` (the entry's folder), `{base}` (its name
 * without extension), `{ext}` (its extension) and `{unnumbered}` (its name without a leading `NNNN-` or `*-`). With
 * `onlyNew`, only an entry naming a file the repository does not have yet (or a pattern, which may add one) implies.
 */
export const ImpliedScopeRule = z.object({
  when: z.string().min(1),
  except: z.array(z.string().min(1)).default([]),
  onlyNew: z.boolean().default(false),
  add: z.array(z.string().min(1)).min(1),
});
export type ImpliedScopeRule = z.infer<typeof ImpliedScopeRule>;

/** `scheduler`: how many cards run at once and which of them may share files. */
export const schedulerSection = z.object({
  maxAgents: z.number().int().min(1).max(32),
  cpuLimit: ratio,
  memoryLimit: ratio,
  maxMergeQueue: z.number().int().min(1),
  /** Under this many free GB on the volumes of the worktrees and temp folders, no new card starts. */
  minFreeDiskGb: z.number().min(0),
  /**
   * The drain before a supervisor update (ADR 0058): when a self-update replaces the session supervisor, no new card
   * or interview starts and running cards get this long to end before they are checkpointed and resumed in their own
   * runtime session after the restart. A heart-only update never drains: its sessions keep running.
   */
  updateDrainMinutes: z.number().min(0),
  /**
   * Merges into boros are collected this long before the self-update applies, so frequent merges restart the heart
   * once per window; cards keep starting meanwhile. A critical fix, a rescue or a change to the update or recovery
   * code applies without waiting. 0 applies at once.
   */
  updateBatchMinutes: z.number().min(0),
  /**
   * How long a due self-update waits for work a restart cannot checkpoint (a card in review, a merge) while new cards
   * keep starting (FIX-160). Past it no new card or review round starts until the update applies; reviews under way
   * wait between rounds and are checkpointed (FIX-256).
   */
  updateMaxWaitMinutes: z.number().min(1).default(60),
  /**
   * How long an update that ends Head sessions (one that replaces the session supervisor) waits for a Head turn under
   * way before it restarts (boros#1717): meanwhile no new Head turn starts, and a message the user sends is stored and
   * answered after the restart. At most 30 minutes; 0 never waits (the turn is taken up again after the restart).
   */
  updateHeadTurnMinutes: z.number().min(0).max(30).default(5),
  /**
   * Optimistic concurrency (FIX-87): how many cards may write the same file at once. Overlaps are resolved when the
   * later card merges; 1 makes any overlap between two writing cards wait. A card in CI, in the merge or waiting for
   * its review writes nothing and counts toward no limit (boros#1426).
   */
  sharedFileConcurrency: z.number().int().min(1).max(32),
  /**
   * The shared-file limit for Markdown files under `docs/` (boros#1426): docs conflicts are cheap to resolve at merge,
   * so more cards may write one at once than sharedFileConcurrency allows.
   */
  sharedDocsConcurrency: z.number().int().min(1).max(32).default(4),
  /**
   * When more than this share of the last 20 merges needed conflict rework, the shared-file limit drops by one; it
   * goes back once the share falls under half of it.
   */
  maxConflictShare: ratio,
  /**
   * Globs whose overlaps never block, besides lockfiles and changelogs (always mergeable). `<repo>:<glob>` applies to
   * that repository only (HEART-175).
   */
  mergeablePaths: z.array(z.string().min(1)),
  /** Globs two cards never write at once, besides migrations (always exclusive). */
  exclusivePaths: z.array(z.string().min(1)),
  /**
   * The most entries a Ready card's write scope may hold (HEART-114): create_cards and promote_card refuse a card
   * above it, and a Ready card above it is split by a replan session before it starts.
   */
  scopeCap: z.number().int().min(1).default(20),
  /**
   * How many scope narrowings (a folder write scope narrowed to the files a card needs, by the `scope` role) run at
   * once (FIX-234). Only cards about to start are narrowed; the others wait their turn.
   */
  scopeNarrowings: z.number().int().min(1).default(2),
  /**
   * Implied write scope (FIX-229): files every card of a kind needs, keyed by a name of the rule (a record, so the
   * Settings page shows each field). Implied entries never count toward scopeCap.
   */
  impliedScope: z.record(z.string().min(1), ImpliedScopeRule).default({}),
  /**
   * When the lowest milestone with open work has fewer open cards than this, the next milestone's near-term
   * backlog cards are promoted to Ready (HEART-148, delivery waves of ADR 0066). 0 never promotes a wave.
   */
  wavePromoteAt: z.number().int().min(0).default(3),
  /**
   * After this many minutes with free agent slots, quota available and Ready cards but no card started, the
   * idle-with-work detector notes it for the head and adds one digest item naming each hold and how long it held
   * (boros#1424). Once per idle stretch.
   */
  idleAlertMinutes: z.number().int().min(1).default(15),
  /**
   * On battery under this charge (percent), no new card starts and running cards are checkpointed and paused between
   * turns, until AC power returns or the charge rises above it (boros#1555). The eat state never changes. 0 never holds.
   */
  batteryMinPercent: z.number().int().min(0).max(100).default(20),
});
