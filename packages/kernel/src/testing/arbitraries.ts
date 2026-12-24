import * as fc from "fast-check";
import type { Actor } from "../envelope/actor.ts";
import type { CommandMeta } from "../envelope/command.ts";
import { type EventPlacement, FIRST_SEQUENCE, SequenceSchema } from "../envelope/event.ts";
import { PolicySchema } from "../policy/policy.ts";
import {
  ActorIdSchema,
  CommandIdSchema,
  EventIdSchema,
  OrganizationIdSchema,
  ProjectIdSchema,
  StreamIdSchema,
} from "../shared/ids.ts";
import { InstantSchema } from "../shared/instant.ts";
import { PlaceSchema } from "../work/place.ts";
import {
  CommitIdSchema,
  MAX_REVIEWED_INSTRUCTIONS_CHARS,
  MAX_TITLE_CHARS,
  PlanSchema,
} from "../work/plan.ts";
import type { Hold } from "../work/state.ts";

/** Generators of valid kernel values for property tests. Each one goes through the real schema. */

export const idText = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);

export const organizationId = idText.map((raw) => OrganizationIdSchema.parse(raw));
export const projectId = idText.map((raw) => ProjectIdSchema.parse(raw));
export const actorId = idText.map((raw) => ActorIdSchema.parse(raw));
export const streamId = idText.map((raw) => StreamIdSchema.parse(raw));
export const commandId = idText.map((raw) => CommandIdSchema.parse(raw));
export const eventId = idText.map((raw) => EventIdSchema.parse(raw));

export const instant = fc.nat().map((ms) => InstantSchema.parse(ms));
export const sequence = fc.integer({ min: FIRST_SEQUENCE }).map((position) => SequenceSchema.parse(position));

export const actor: fc.Arbitrary<Actor> = fc.oneof(
  fc.record({ kind: fc.constant("person" as const), id: actorId }),
  fc.record({ kind: fc.constant("service" as const), id: actorId }),
  fc.constant({ kind: "system" as const }),
);

export const commandMeta: fc.Arbitrary<CommandMeta> = fc.record({
  id: commandId,
  organization: organizationId,
  project: projectId,
  actor,
  issuedAt: instant,
});

export const eventPlacement: fc.Arbitrary<EventPlacement> = fc.record({
  id: eventId,
  stream: streamId,
  sequence,
  occurredAt: instant,
});

export const commitId = fc.stringMatching(/^[0-9a-f]{40}$/).map((raw) => CommitIdSchema.parse(raw));

/** The id of a commit under either hash that git names commits with: SHA-1 or SHA-256. */
export const anyCommitId = fc
  .stringMatching(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
  .map((raw) => CommitIdSchema.parse(raw));

/**
 * A place outside boros as a forge names one: the address of a page of the web, with a number or
 * without. An address that the schema would not take is not one that a stream is ever told.
 */
export const place = fc
  .record({ address: fc.webUrl(), number: fc.integer({ min: 1 }) }, { requiredKeys: ["address"] })
  .filter((raw) => PlaceSchema.safeParse(raw).success)
  .map((raw) => PlaceSchema.parse(raw));

export const step = fc.record({
  title: fc.string({ minLength: 1, maxLength: 40 }),
  instructions: fc.string({ minLength: 1, maxLength: 80 }),
});

export const plan = fc.array(step, { minLength: 1, maxLength: 4 }).map((steps) => PlanSchema.parse(steps));

/** Instructions around what a review is shown of them: one shorter, as long, one longer, or far longer. */
const aroundTheCut = fc.oneof(
  fc.integer({ min: -1, max: 1 }).map((by) => "x".repeat(MAX_REVIEWED_INSTRUCTIONS_CHARS + by)),
  fc.string({ minLength: MAX_REVIEWED_INSTRUCTIONS_CHARS, maxLength: 2 * MAX_REVIEWED_INSTRUCTIONS_CHARS }),
);

/** A plan whose steps may ask more than a review is shown of them, with titles as long as they may be. */
export const wordyPlan = fc
  .array(
    fc.record({
      title: fc.string({ minLength: 1, maxLength: MAX_TITLE_CHARS }),
      instructions: fc.oneof(fc.string({ minLength: 1, maxLength: 80 }), aroundTheCut),
    }),
    { minLength: 1, maxLength: 4 },
  )
  .map((steps) => PlanSchema.parse(steps));

/** A policy with the defaults, and a runtime that exists only in tests. */
export const TEST_POLICY = PolicySchema.parse({ routes: { implement: { runtime: "scripted" } } });

/**
 * The same policy without a new plan of what is left: a stream that tried everything else is parked
 * there. For the tests of what a parked stream is, and of what is done with it afterwards.
 */
export const NO_REPLAN_POLICY = PolicySchema.parse({ ...TEST_POLICY, replan: { times: 0 } });

/** The runtimes and models that the routes of a generated policy name. A route may name no model. */
export const RUNTIMES = ["scripted", "claude"] as const;
export const MODELS = ["small", "large"] as const;

export const route = fc.record(
  { runtime: fc.constantFrom(...RUNTIMES), model: fc.constantFrom(...MODELS) },
  { requiredKeys: ["runtime"] },
);

/**
 * A route of a policy: with or without a route of its own to use while it is held, which may be
 * another model of the same runtime, another runtime, or even the same route.
 */
export const policyRoute = fc.record(
  {
    runtime: fc.constantFrom(...RUNTIMES),
    model: fc.constantFrom(...MODELS),
    whileHeld: route,
  },
  { requiredKeys: ["runtime"] },
);

/**
 * A runtime that refused work until an instant of the first half minute: for the whole runtime, or
 * for one of its models alone.
 */
export const hold: fc.Arbitrary<Hold> = fc.record(
  {
    runtime: fc.constantFrom(...RUNTIMES),
    model: fc.constantFrom(...MODELS),
    until: fc.nat({ max: 30 }).map((seconds) => InstantSchema.parse(seconds * 1_000)),
    why: fc.constant("out of quota"),
  },
  { requiredKeys: ["runtime", "until", "why"] },
);

/** Budgets small enough for a walk to reach them: the runs of a walk cost up to a few dollars each. */
const tier = fc.constantFrom("T0", "T1", "T2", "T3");

/**
 * Routes with and without a planner, a reviewer and the rungs of the ladder of their own, as an
 * owner may or may not name them, each with or without a route to use while it is held.
 */
const routes = fc.record(
  {
    implement: policyRoute,
    plan: policyRoute,
    review: policyRoute,
    rescue: policyRoute,
    diagnose: policyRoute,
    compete: fc.array(policyRoute, { maxLength: 3 }),
  },
  { requiredKeys: ["implement"] },
);

export const policy = fc
  .record({
    maxAttemptsPerStep: fc.integer({ min: 1, max: 5 }),
    maxConcurrentStreams: fc.integer({ min: 1, max: 16 }),
    routes,
    budget: fc.record({ streamUsd: fc.integer({ min: 1, max: 12 }) }),
    risk: fc.record({ autonomy: tier }),
    gates: fc.record({ rerunsOnFailure: fc.integer({ min: 0, max: 3 }) }),
    review: fc.record({ fromTier: tier, maxRounds: fc.integer({ min: 1, max: 4 }) }),
    replan: fc.record({ times: fc.integer({ min: 0, max: 1 }) }),
  })
  .map((raw) => PolicySchema.parse(raw));

/**
 * Policies under which a change of T3 ends above what boros takes into the trunk by itself, and a
 * step has a second attempt: a change that was let in can then be repaired for a trunk that moved.
 */
export const letInPolicy = fc.tuple(policy, fc.constantFrom("T0", "T1", "T2")).map(([limits, autonomy]) =>
  PolicySchema.parse({
    ...limits,
    maxAttemptsPerStep: Math.max(2, limits.maxAttemptsPerStep),
    risk: { ...limits.risk, autonomy },
  }),
);
