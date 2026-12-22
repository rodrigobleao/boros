import { createHash } from "node:crypto";
import { handleCommand, type ProjectConfig, reportOf, summaryOf } from "@boros/application";
import {
  CommandIdSchema,
  InstantSchema,
  IntentSchema,
  PlanSchema,
  type StreamCommand,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import { z } from "zod";
import { ACCEPTED, DEFAULT_PAGE, DERIVED_ID_CHARS, MAX_PAGE, OK } from "./constants.ts";
import { conflict, notFound } from "./problem.ts";
import type { Call, Reply } from "./route.ts";
import { type StreamView, viewOf } from "./views.ts";

/** A request for work: what is wanted and, for whoever already knows them, the steps. */
export const WorkRequestSchema = z.strictObject({
  intent: IntentSchema,
  /** The steps to carry out. Left out, boros plans them. */
  steps: PlanSchema.optional(),
  /** A name for the stream, chosen by the client. Left out, boros names it. */
  stream: StreamIdSchema.optional(),
});

export const SubmittedSchema = z.object({
  stream: StreamIdSchema,
  /** `duplicate` when this very request was already received: nothing happened the second time. */
  result: z.enum(["accepted", "duplicate"]),
});

export const PageSchema = z.strictObject({
  /** The position after which to read. Zero, or nothing, reads from the start. */
  after: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().positive().max(MAX_PAGE).default(DEFAULT_PAGE),
});

export function projectOf(call: Call): ProjectConfig {
  if (!call.project) throw notFound("project");
  return call.project;
}

/**
 * An id made from the key that the client chose, so that the same request sent twice is the same
 * command on the same stream. The key of one caller never meets the key of another.
 */
export function derived(call: Call, key: string, purpose: string): string {
  const { organization, actor } = call.principal;
  const text = [purpose, organization, actor.kind, actor.id, key].join("\n");
  return createHash("sha256").update(text).digest("hex").slice(0, DERIVED_ID_CHARS);
}

export async function submitWork(call: Call): Promise<Reply> {
  const project = projectOf(call);
  const request = WorkRequestSchema.parse(call.body);
  const key = call.idempotencyKey;
  const { app } = call;
  const stream = request.stream ?? StreamIdSchema.parse(key ? derived(call, key, "stream") : app.ids.next());
  const command: StreamCommand = request.steps
    ? { type: "PlanStream", intent: request.intent, plan: request.steps }
    : { type: "OpenStream", intent: request.intent };
  const meta = {
    id: CommandIdSchema.parse(key ? derived(call, key, "command") : app.ids.next()),
    organization: project.organization,
    project: project.id,
    actor: call.principal.actor,
    issuedAt: app.clock.now(),
  };
  const result = await app.store.transaction((tx) => handleCommand(app, tx, meta, stream, command));
  if (result.kind === "refused" || result.kind === "rejected") {
    throw conflict(`There is already a stream named ${stream}. Choose another name, or leave the name out.`);
  }
  if (result.kind === "accepted") call.onWork();
  return { status: result.kind === "accepted" ? ACCEPTED : OK, body: { stream, result: result.kind } };
}

export async function listStreams(call: Call): Promise<Reply> {
  const { organization, id: project } = projectOf(call);
  const streams = await call.app.store.transaction(async (tx) => {
    const views: StreamView[] = [];
    for (const stream of await tx.streamsOf({ organization, project })) {
      const view = viewOf(await tx.eventsOf(stream));
      if (view) views.push(view);
    }
    return views;
  });
  return { status: OK, body: { streams } };
}

/** The events of a stream of this project. A stream of another project, or of another organization, is not found. */
export async function historyIn(call: Call, stream: StreamId) {
  const { organization, id: project } = projectOf(call);
  const history = await call.app.store.transaction((tx) => tx.eventsOf(stream));
  const first = history[0]?.meta;
  if (!first || first.organization !== organization || first.project !== project) throw notFound("stream");
  return history;
}

export function streamIn(call: Call): StreamId {
  const named = StreamIdSchema.safeParse(call.params["stream"]);
  if (!named.success) throw notFound("stream");
  return named.data;
}

export async function showStream(call: Call): Promise<Reply> {
  const view = viewOf(await historyIn(call, streamIn(call)));
  if (!view) throw notFound("stream");
  return { status: OK, body: view };
}

export async function listEvents(call: Call): Promise<Reply> {
  return { status: OK, body: { events: await historyIn(call, streamIn(call)) } };
}

/** Everything that happened in the organization of the caller, in the order it was recorded. */
export async function exportEvents(call: Call): Promise<Reply> {
  const { after, limit } = PageSchema.parse(call.query);
  const { organization } = call.principal;
  const rows = await call.app.store.transaction((tx) => tx.eventsAfter(organization, after, limit));
  return { status: OK, lines: rows.map(({ position, value }) => ({ position, ...value })) };
}

/** Everything the organization of the caller asked of boros, also what was refused. */
export async function exportCommands(call: Call): Promise<Reply> {
  const { after, limit } = PageSchema.parse(call.query);
  const { organization } = call.principal;
  const rows = await call.app.store.transaction((tx) => tx.commandsAfter(organization, after, limit));
  return { status: OK, lines: rows.map(({ position, value }) => ({ position, ...value })) };
}

const MS_PER_DAY = 86_400_000;
const MAX_REPORT_DAYS = 3_650;

export const ReportQuerySchema = z.strictObject({
  /** How many of the last days to report on. Left out, all the work of the project. */
  days: z.coerce.number().int().positive().max(MAX_REPORT_DAYS).optional(),
});

/** The events of every stream of the project of the call, one history for each stream. */
async function historiesOfProject(call: Call) {
  const { organization, id: project } = projectOf(call);
  return call.app.store.transaction(async (tx) => {
    const all = [];
    for (const stream of await tx.streamsOf({ organization, project })) all.push(await tx.eventsOf(stream));
    return all;
  });
}

/** How the work of a project went, from its events. */
export async function reportWork(call: Call): Promise<Reply> {
  const { days } = ReportQuerySchema.parse(call.query);
  const now = call.app.clock.now();
  const since = days === undefined ? undefined : InstantSchema.parse(Math.max(0, now - days * MS_PER_DAY));
  return { status: OK, body: reportOf(await historiesOfProject(call), since) };
}

const DEFAULT_SUMMARY_DAYS = 1;

export const SummaryQuerySchema = z.strictObject({
  /** How many of the last days to summarize. */
  days: z.coerce.number().int().positive().max(MAX_REPORT_DAYS).default(DEFAULT_SUMMARY_DAYS),
});

/** What boros did over the last days, from its events, for a person to read. */
export async function summarizeWork(call: Call): Promise<Reply> {
  const { days } = SummaryQuerySchema.parse(call.query);
  const now = InstantSchema.parse(call.app.clock.now());
  const since = InstantSchema.parse(Math.max(0, now - days * MS_PER_DAY));
  return { status: OK, body: summaryOf(await historiesOfProject(call), since, now) };
}
