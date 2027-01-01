import {
  type Cursor,
  CursorSchema,
  type ForgeSilence,
  ForgeSilenceSchema,
  type InstallationRecord,
  InstallationRecordSchema,
  type Look,
  LookSchema,
  type PendingEffect,
  type QueueStop,
  QueueStopSchema,
  refusalOf,
  type StoredEvent,
  whyNoEvent,
} from "@boros/application";
import {
  EffectIdSchema,
  EffectSchema,
  EventMetaSchema,
  InstantSchema,
  OrganizationIdSchema,
  ProjectIdSchema,
  StreamEventSchema,
  StreamIdSchema,
  storedEffect,
  storedEvent,
} from "@boros/kernel";
import { z } from "zod";

/**
 * How the rows of the store are read back. What is read from the database is outside data like
 * any other, so every row is parsed again, and a row that this program cannot read says so.
 */

const OriginSchema = z.object({ organization: OrganizationIdSchema, project: ProjectIdSchema });
const EventRowSchema = z.object({ meta: z.string(), body: z.string() });
const SilenceRowSchema = z.object({ forge_silence: z.string().nullable() });
const EffectRowSchema = SilenceRowSchema.extend({
  id: z.string(),
  stream: z.string(),
  origin: z.string(),
  body: z.string(),
  retry_at: z.number().nullable(),
});
const LookRowSchema = z.object({ body: z.string() });
const InstallationRowSchema = z.object({ body: z.string() });
const QueueStopRowSchema = z.object({ body: z.string() });
const PlaceRowSchema = z.object({ position: z.number() });

/** What a text of a row says, read as JSON. Nothing for a text that is not JSON, which no schema then takes. */
export function jsonIn(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** A row of the log as it was read: its event, or why it is no event that this program reads. */
export type RowRead =
  | { readonly kind: "event"; readonly event: StoredEvent }
  | { readonly kind: "unreadable"; readonly why: string };

/**
 * What is read from the database is parsed again: a row is outside data like any other. A row that
 * is refused is not thrown as it is: whoever asked says what becomes of the rows around it.
 */
export function eventIn(row: unknown): RowRead {
  const texts = EventRowSchema.parse(row);
  const [envelope, said] = [jsonIn(texts.meta), storedEvent(jsonIn(texts.body))];
  const meta = EventMetaSchema.safeParse(envelope);
  const body = StreamEventSchema.safeParse(said);
  if (meta.success && body.success) return { kind: "event", event: { meta: meta.data, body: body.data } };
  const why = refusalOf("envelope", EventMetaSchema, envelope) ?? whyNoEvent(said) ?? "";
  return { kind: "unreadable", why };
}

/** The place of a row in the log is the cursor to go on from once it was read. */
export function toCursor(row: unknown): Cursor {
  return CursorSchema.parse(PlaceRowSchema.parse(row).position);
}

export function forgeSilenceIn(row: unknown): ForgeSilence | undefined {
  const { forge_silence: text } = SilenceRowSchema.parse(row);
  return ForgeSilenceSchema.safeParse(jsonIn(String(text))).data;
}

/** The effect of a row, or none when it is no effect that this program reads: nothing could carry it out. */
export function pendingIn(row: unknown): PendingEffect[] {
  const { id, stream, origin, body, retry_at: retryAt } = EffectRowSchema.parse(row);
  const effect = EffectSchema.safeParse(storedEffect(jsonIn(body)));
  if (!effect.success) return [];
  const forgeSilence = forgeSilenceIn(row);
  return [
    {
      id: EffectIdSchema.parse(id),
      stream: StreamIdSchema.parse(stream),
      origin: OriginSchema.parse(JSON.parse(origin)),
      effect: effect.data,
      ...(retryAt === null ? {} : { retryAt: InstantSchema.parse(retryAt) }),
      ...(forgeSilence === undefined ? {} : { forgeSilence }),
    },
  ];
}

/** The look of a row, or none when it is no look that this program reads. */
export function lookIn(row: unknown): Look[] {
  const look = LookSchema.safeParse(jsonIn(LookRowSchema.parse(row).body));
  return look.success ? [look.data] : [];
}

export function installationRecordIn(row: unknown): InstallationRecord[] {
  const record = InstallationRecordSchema.safeParse(jsonIn(InstallationRowSchema.parse(row).body));
  return record.success ? [record.data] : [];
}

export function queueStopIn(row: unknown): QueueStop[] {
  const stop = QueueStopSchema.safeParse(jsonIn(QueueStopRowSchema.parse(row).body));
  return stop.success ? [stop.data] : [];
}
