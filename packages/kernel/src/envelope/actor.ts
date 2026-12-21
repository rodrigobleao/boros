import { z } from "zod";
import { ActorIdSchema } from "../shared/ids.ts";

/**
 * Who is behind a command.
 * - `person`: someone signed in.
 * - `service`: a token used by CI or an integration.
 * - `system`: boros acting on its own, for example the scheduler.
 */
export const ActorSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("person"), id: ActorIdSchema }).readonly(),
  z.object({ kind: z.literal("service"), id: ActorIdSchema }).readonly(),
  z.object({ kind: z.literal("system") }).readonly(),
]);
export type Actor = z.infer<typeof ActorSchema>;
