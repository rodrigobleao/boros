import * as fc from "fast-check";
import type { Actor } from "../envelope/actor.ts";
import type { CommandMeta } from "../envelope/command.ts";
import { type EventPlacement, FIRST_SEQUENCE, SequenceSchema } from "../envelope/event.ts";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import { PolicyHashSchema } from "../policy/policy-hash.ts";
import type { MachineReading } from "../scheduling/places-open.ts";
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
  MAX_INSTRUCTIONS_CHARS,
  MAX_REVIEWED_PLAN_INSTRUCTIONS_CHARS,
  MAX_STEPS,
  PlanSchema,
} from "../work/plan.ts";
import type { Hold } from "../work/state.ts";
import { CHANGES } from "./walk.ts";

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

export const policyHash = fc.stringMatching(/^[0-9a-f]{16}$/).map((raw) => PolicyHashSchema.parse(raw));

export const startConditions = fc.record(
  { policyHash, borosCommit: commitId },
  { requiredKeys: [], noNullPrototype: true },
);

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

const lengthsOfShortAndLongSteps = fc.array(
  fc.oneof(
    fc.integer({ min: 1, max: 80 }),
    fc.integer({ min: 500, max: 5_000 }),
    fc.integer({ min: 1, max: MAX_INSTRUCTIONS_CHARS }),
  ),
  { minLength: 1, maxLength: MAX_STEPS, size: "max" },
);

const lengthsAroundTheReviewLimit = fc
  .record({
    others: fc.array(fc.integer({ min: 1, max: 1_000 }), {
      minLength: 1,
      maxLength: MAX_STEPS - 1,
      size: "max",
    }),
    overTheLimit: fc.integer({ min: -1, max: 1 }),
  })
  .map(({ others, overTheLimit }) => {
    const inOthers = others.reduce((sum, length) => sum + length, 0);
    return [...others, MAX_REVIEWED_PLAN_INSTRUCTIONS_CHARS + overTheLimit - inOthers];
  });

export const instructionLengthsOfWordyPlan = fc.oneof(
  lengthsOfShortAndLongSteps,
  lengthsAroundTheReviewLimit,
);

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

/** Every file that a change of a walk touches, in any folder: a walk of long texts puts it under one of its own. */
const CHANGED_FILES = [...new Set(CHANGES.flatMap(({ paths }) => paths))].map((path) => `**/${path}`);

/**
 * Rules of risk as an owner may leave or write them: the default ones, none at all, or one for each
 * file that a walk changes, at a tier of its own.
 */
const rules = fc.oneof(
  fc.constant(TEST_POLICY.risk.rules),
  fc.constant([]),
  fc.tuple(...CHANGED_FILES.map((file) => tier.map((own) => ({ tier: own, paths: [file] })))),
);

/** What judges a change, with and without each of the files that a walk changes, and the tiers that it asks for. */
const judges = fc.record({
  tier,
  testsTier: tier,
  trunkTestsTier: tier,
  paths: fc.subarray(["AGENTS.md", "package.json"]),
  tests: fc.subarray(["*.test.*"]),
});

/** The size of each change of a walk: at any of them, that change is not a large one and every larger one is. */
const largeChangeLines = fc.constantFrom(...new Set(CHANGES.map(({ lines }) => lines)));

/** Every number of revisits that the schema takes, after every wait that it takes. */
const revisit = fc.record({
  times: fc.integer({ min: 0, max: 5 }),
  afterMinutes: fc.integer({ min: 1, max: 1_440 }),
});

/** Every pause and every longest hold of a runtime that the schema takes. */
const quota = fc.record({
  retryMinutes: fc.integer({ min: 1, max: 240 }),
  longestHoldMinutes: fc.integer({ min: 1, max: 1_440 }),
});

const HIGHEST_NUMBER_OF_PLACES = 16;

function withLowestUnderHighest<
  Limits extends { readonly maxConcurrentStreams: number; readonly places: { readonly lowest: number } },
>(limits: Limits) {
  const lowest = Math.min(limits.places.lowest, limits.maxConcurrentStreams);
  return { ...limits, places: { ...limits.places, lowest } };
}

const placesLimits = fc.record({
  lowest: fc.integer({ min: 1, max: HIGHEST_NUMBER_OF_PLACES }),
  loadLimit: fc.oneof(fc.constant(0), fc.double({ min: 0.5, max: 64, noNaN: true })),
  freeMemoryFloorMegabytes: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 64_000 })),
});

/**
 * Policies of owners who tuned what a stream is held to: the attempts at a step, the streams at the
 * same time, the routes, the budget of a stream, the autonomy, the rules of risk, what judges a
 * change, the size of a large change, the reruns of the gates, the review, the new plans, the
 * revisits and the quota. The rest is at its default, and so is the tier of a path that no rule
 * names. The budgets are small enough for a walk to reach them: its runs cost up to a few dollars each.
 */
export const policy = fc
  .record({
    maxAttemptsPerStep: fc.integer({ min: 1, max: 5 }),
    maxConcurrentStreams: fc.integer({ min: 1, max: HIGHEST_NUMBER_OF_PLACES }),
    places: placesLimits,
    routes,
    budget: fc.record({ streamUsd: fc.integer({ min: 1, max: 12 }) }),
    risk: fc.record({ autonomy: tier, rules, judges, largeChangeLines }),
    gates: fc.record({ rerunsOnFailure: fc.integer({ min: 0, max: 3 }) }),
    review: fc.record({ fromTier: tier, maxRounds: fc.integer({ min: 1, max: 4 }) }),
    replan: fc.record({ times: fc.integer({ min: 0, max: 1 }) }),
    revisit,
    quota,
  })
  .map((raw) => PolicySchema.parse(withLowestUnderHighest(raw)));

export function withHighestPlaces(limits: Policy, highest: number): Policy {
  return PolicySchema.parse(withLowestUnderHighest({ ...limits, maxConcurrentStreams: highest }));
}

const machineLoad = fc.double({ min: 0, max: 64, noNaN: true });
const megabytes = fc.nat({ max: 64_000 });
const pastALimit = fc.integer({ min: 1, max: 1_000 });

export const machineReading: fc.Arbitrary<MachineReading> = fc.oneof(
  fc.constant({ kind: "unwatched" } as const),
  fc.record({ kind: fc.constant("under" as const), load: machineLoad, freeMemoryMegabytes: megabytes }),
  fc
    .tuple(machineLoad, pastALimit)
    .map(([limit, past]) => ({ kind: "over", passed: "load", found: limit + past, limit }) as const),
  fc
    .tuple(megabytes, pastALimit)
    .map(([found, past]) => ({ kind: "over", passed: "free-memory", found, limit: found + past }) as const),
  fc.record({ kind: fc.constant("unread" as const), why: fc.constant("the system gave no load") }),
);

/**
 * The same policy with its rules of risk fixed at the default ones, for what rests on the tier that
 * they give a file: `.env.production` is T3, and `README.md` is T0.
 */
export function withDefaultRules(limits: Policy): Policy {
  return PolicySchema.parse({ ...limits, risk: { ...limits.risk, rules: TEST_POLICY.risk.rules } });
}

/**
 * Policies under which a change of T3 ends above what boros takes into the trunk by itself, and a
 * step has a second attempt: a change that was let in can then be repaired for a trunk that moved.
 * Their rules of risk are fixed at the default ones, so that `.env.production` is such a change.
 */
export const letInPolicy = fc
  .tuple(policy.map(withDefaultRules), fc.constantFrom("T0", "T1", "T2"))
  .map(([limits, autonomy]) =>
    PolicySchema.parse({
      ...limits,
      maxAttemptsPerStep: Math.max(2, limits.maxAttemptsPerStep),
      risk: { ...limits.risk, autonomy },
    }),
  );
