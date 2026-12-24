import { z } from "zod";

/** Ids travel in file names, branch names and URLs, so they stay short. */
export const ID_MAX_CHARS = 64;

/** Letters, digits, dash and underscore. The first character is a letter or a digit. */
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/**
 * One schema per kind of id. The brand keeps kinds apart at compile time: a project id cannot be
 * passed where a stream id is expected, although both are strings.
 */
const idSchema = <Kind extends string>(kind: Kind) =>
  z.string().regex(ID_PATTERN).max(ID_MAX_CHARS).brand(kind);

export const OrganizationIdSchema = idSchema("OrganizationId");
export type OrganizationId = z.infer<typeof OrganizationIdSchema>;

export const ProjectIdSchema = idSchema("ProjectId");
export type ProjectId = z.infer<typeof ProjectIdSchema>;

export const ActorIdSchema = idSchema("ActorId");
export type ActorId = z.infer<typeof ActorIdSchema>;

export const StreamIdSchema = idSchema("StreamId");
export type StreamId = z.infer<typeof StreamIdSchema>;

export const CommandIdSchema = idSchema("CommandId");
export type CommandId = z.infer<typeof CommandIdSchema>;

export const EventIdSchema = idSchema("EventId");
export type EventId = z.infer<typeof EventIdSchema>;

export const EffectIdSchema = idSchema("EffectId");
export type EffectId = z.infer<typeof EffectIdSchema>;
