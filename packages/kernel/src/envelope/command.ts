import { z } from "zod";
import { CommandIdSchema, OrganizationIdSchema, ProjectIdSchema } from "../shared/ids.ts";
import { InstantSchema } from "../shared/instant.ts";
import { ActorSchema } from "./actor.ts";

/**
 * What every command carries besides its own data: who asked, for which organization and project,
 * and when. It is recorded before the command is processed, so a restart never loses a request.
 */
export const CommandMetaSchema = z
  .object({
    id: CommandIdSchema,
    organization: OrganizationIdSchema,
    project: ProjectIdSchema,
    actor: ActorSchema,
    issuedAt: InstantSchema,
  })
  .readonly();
export type CommandMeta = z.infer<typeof CommandMetaSchema>;
