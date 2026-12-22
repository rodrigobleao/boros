import { type Steering, steer } from "@boros/application";
import { CommandIdSchema, CommitIdSchema, type Rejection, SummarySchema } from "@boros/kernel";
import { z } from "zod";
import { OK } from "./constants.ts";
import { derived, historyIn, projectOf, streamIn } from "./handlers.ts";
import { conflict, notFound } from "./problem.ts";
import type { Call, Reply } from "./route.ts";
import { viewOf } from "./views.ts";

/** Why a stream is stopped, in the words of whoever stops it. Left out, the record only says that it was. */
export const CancelSchema = z.strictObject({ why: SummarySchema.min(1).optional() });

/**
 * The commit that was looked at. When it is given, the change is let in only if that is still the
 * commit that waits. Left out, whatever waits is let in.
 */
export const AuthorizeSchema = z.strictObject({ commit: CommitIdSchema.optional() });

/** What to tell a caller whose command the rules of the stream refused, by the reason they gave. */
const REFUSALS: Readonly<Record<Rejection["reason"], string>> = {
  already_planned: "The stream exists already.",
  unexpected_command: "The stream is not waiting for this.",
  stale_report: "The stream is not waiting for this.",
  too_late: "The stream is entering the trunk, and may already be there.",
  needs_authorization: "The stream waits for an authorization, and taking it up again is not one.",
  budget_exhausted: "The stream spent what it may. Give it more in the policy before taking it up again.",
  another_commit: "The commit that was named is not the one that waits.",
};

/**
 * Takes to a stream what the caller says, and answers the stream as it is afterwards. With an
 * Idempotency-Key header the same order sent twice is taken once. An order that the rules of the
 * stream refuse changes nothing, and the answer says why.
 */
async function tell(call: Call, word: string, command: Steering): Promise<Reply> {
  const { app } = call;
  const project = projectOf(call);
  const stream = streamIn(call);
  await historyIn(call, stream);
  const key = call.idempotencyKey;
  const meta = {
    id: CommandIdSchema.parse(key ? derived(call, key, `${word} ${stream}`) : app.ids.next()),
    organization: project.organization,
    project: project.id,
    actor: call.principal.actor,
    issuedAt: app.clock.now(),
  };
  const result = await steer(app, meta, stream, command);
  if (result.kind === "refused") throw notFound("stream");
  if (result.kind === "rejected") {
    const { reason, status } = result.rejection;
    throw conflict(`${REFUSALS[reason]} It is ${status}.`);
  }
  if (result.kind === "accepted") call.onWork();
  return { status: OK, body: viewOf(await historyIn(call, stream)) };
}

export function cancelStream(call: Call): Promise<Reply> {
  const { why } = CancelSchema.parse(call.body);
  return tell(call, "cancel", { type: "CancelStream", ...(why === undefined ? {} : { why }) });
}

export function resumeStream(call: Call): Promise<Reply> {
  return tell(call, "resume", { type: "ResumeStream" });
}

export function authorizeStream(call: Call): Promise<Reply> {
  const { commit } = AuthorizeSchema.parse(call.body);
  return tell(call, "authorize", {
    type: "AuthorizeStream",
    ...(commit === undefined ? {} : { head: commit }),
  });
}
