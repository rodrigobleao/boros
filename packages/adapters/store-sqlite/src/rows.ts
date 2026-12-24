import {
  type Cursor,
  CursorSchema,
  type PendingEffect,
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
} from "@boros/kernel";
import { z } from "zod";

// How the rows of the log and of the effects are read back: each one is outside data, parsed again.

const OriginSchema = z.object({ organization: OrganizationIdSchema, project: ProjectIdSchema });
const EventRowSchema = z.object({ meta: z.string(), body: z.string() });
const EffectRowSchema = z.object({
  id: z.string(),
  stream: z.string(),
  origin: z.string(),
  body: z.string(),
  retry_at: z.number().nullable(),
});
const PlaceRowSchema = z.object({ position: z.number() });

/** What a text of a row says, read as JSON. Nothing for a text that is not JSON, which no schema then takes. */
function jsonIn(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** A row of the log as it was read: its event, or why it is no event that this program reads. */
type RowRead =
  | { readonly kind: "event"; readonly event: StoredEvent }
  | { readonly kind: "unreadable"; readonly why: string };

/**
 * What is read from the database is parsed again: a row is outside data like any other. A row that
 * is refused is not thrown as it is: whoever asked says what becomes of the rows around it.
 */
export function eventIn(row: unknown): RowRead {
  const texts = EventRowSchema.parse(row);
  const [envelope, said] = [jsonIn(texts.meta), jsonIn(texts.body)];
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

/** The effect of a row, or none when it is no effect that this program reads: nothing could carry it out. */
export function pendingIn(row: unknown): PendingEffect[] {
  const { id, stream, origin, body, retry_at: retryAt } = EffectRowSchema.parse(row);
  const effect = EffectSchema.safeParse(jsonIn(body));
  if (!effect.success) return [];
  return [
    {
      id: EffectIdSchema.parse(id),
      stream: StreamIdSchema.parse(stream),
      origin: OriginSchema.parse(JSON.parse(origin)),
      effect: effect.data,
      ...(retryAt === null ? {} : { retryAt: InstantSchema.parse(retryAt) }),
    },
  ];
}
