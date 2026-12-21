import { z } from "zod";
import {
  CommandIdSchema,
  EventIdSchema,
  OrganizationIdSchema,
  ProjectIdSchema,
  StreamIdSchema,
} from "../shared/ids.ts";
import { InstantSchema } from "../shared/instant.ts";
import { ActorSchema } from "./actor.ts";
import type { CommandMeta } from "./command.ts";

/** The first event of a stream has this sequence number. */
export const FIRST_SEQUENCE = 1;

/** The position of an event in its stream. Positions are whole numbers with no gaps. */
export const SequenceSchema = z.number().int().min(FIRST_SEQUENCE).brand("Sequence");
export type Sequence = z.infer<typeof SequenceSchema>;

/**
 * What every event carries besides its own data. The log of these events is the single source of
 * truth about the work: everything a screen or a report shows is derived from it.
 */
export const EventMetaSchema = z
  .object({
    id: EventIdSchema,
    organization: OrganizationIdSchema,
    project: ProjectIdSchema,
    actor: ActorSchema,
    stream: StreamIdSchema,
    sequence: SequenceSchema,
    causedBy: CommandIdSchema,
    occurredAt: InstantSchema,
  })
  .readonly();
export type EventMeta = z.infer<typeof EventMetaSchema>;

/** Where a new event goes. The caller decides it: the kernel never invents an id or reads the clock. */
export const EventPlacementSchema = z
  .object({
    id: EventIdSchema,
    stream: StreamIdSchema,
    sequence: SequenceSchema,
    occurredAt: InstantSchema,
  })
  .readonly();
export type EventPlacement = z.infer<typeof EventPlacementSchema>;

/**
 * The envelope of an event that a command produced. Organization, project and actor are copied from
 * the command, so an event can never land in another organization than the command that caused it.
 */
export function eventMetaFor(command: CommandMeta, placement: EventPlacement): EventMeta {
  return {
    id: placement.id,
    organization: command.organization,
    project: command.project,
    actor: command.actor,
    stream: placement.stream,
    sequence: placement.sequence,
    causedBy: command.id,
    occurredAt: placement.occurredAt,
  };
}
