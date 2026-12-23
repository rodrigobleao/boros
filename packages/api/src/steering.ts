import { type Steering, tellStream } from "@boros/application";
import { CommitIdSchema, type Rejection, SummarySchema } from "@boros/kernel";
import { z } from "zod";
import { OK } from "./constants.ts";
import { askerOf, onceOf, readingIn, streamIn } from "./handlers.ts";
import { conflict, notFound } from "./problem.ts";
import type { Call, Reply } from "./route.ts";
import { viewOf } from "./views.ts";

/** Why a stream is stopped, in the words of whoever stops it. Left out, the record only says that it was. */
export const CancelSchema = z.strictObject({ why: SummarySchema.min(1).optional() });

/**
 * The commit that was looked at. When it is given, the change is let in only if that is still the
 * commit that the stream keeps. Left out, whatever the stream keeps is let in.
 */
export const AuthorizeSchema = z.strictObject({ commit: CommitIdSchema.optional() });

/** What to tell a caller whose command the rules of the stream refused, by the reason they gave. */
const REFUSALS: Readonly<Record<Rejection["reason"], string>> = {
  already_planned: "The stream exists already.",
  unexpected_command: "The stream is not waiting for this.",
  stale_report: "The stream is not waiting for this.",
  too_late: "The stream is entering the trunk, and may already be there.",
  needs_authorization:
    "The change of the stream is above what its request lets into the trunk by itself. Taking the stream up again does not let it in: authorize does, unless the stream was cancelled, and then only a new request does.",
  budget_exhausted: "The stream spent what it may. Give it more in the policy before taking it up again.",
  another_commit: "The commit that was named is not the one that the stream keeps.",
};

/**
 * Takes to a stream what the caller says, and answers the stream as it is afterwards. With an
 * Idempotency-Key header the same order sent twice is taken once. An order that the rules of the
 * stream refuse changes nothing, and the answer says why.
 */
async function tell(call: Call, command: Steering): Promise<Reply> {
  const asker = askerOf(call);
  const stream = streamIn(call);
  const result = await tellStream(call.app, asker, stream, command, onceOf(call));
  if (result.kind === "refused") throw notFound("stream");
  if (result.kind === "rejected") {
    const { reason, status } = result.rejection;
    throw conflict(`${REFUSALS[reason]} It is ${status}.`);
  }
  if (result.kind === "accepted") call.onWork();
  return { status: OK, body: viewOf(await readingIn(call, stream)) };
}

export function cancelStream(call: Call): Promise<Reply> {
  return tell(call, { type: "CancelStream", ...CancelSchema.parse(call.body) });
}

export function resumeStream(call: Call): Promise<Reply> {
  return tell(call, { type: "ResumeStream" });
}

export function authorizeStream(call: Call): Promise<Reply> {
  const { commit } = AuthorizeSchema.parse(call.body);
  return tell(call, {
    type: "AuthorizeStream",
    ...(commit === undefined ? {} : { head: commit }),
  });
}
