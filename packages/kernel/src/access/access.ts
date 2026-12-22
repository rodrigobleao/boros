import { z } from "zod";
import { ActorIdSchema, type OrganizationId, OrganizationIdSchema, ProjectIdSchema } from "../shared/ids.ts";

/**
 * What someone may do in a project. Each role may do everything the one before it may.
 * - `viewer`: read the streams and their events.
 * - `requester`: also ask for work, stop it, and take up again what stopped.
 * - `admin`: also let into the trunk a change that boros does not take there by itself, and read the
 *   trail of everything the organization asked and everything that happened.
 */
export const RoleSchema = z.enum(["viewer", "requester", "admin"]);
export type Role = z.infer<typeof RoleSchema>;

export const ActionSchema = z.enum(["read", "request", "authorize", "audit"]);
export type Action = z.infer<typeof ActionSchema>;

const ALLOWED: Readonly<Record<Role, readonly Action[]>> = {
  viewer: ["read"],
  requester: ["read", "request"],
  admin: ["read", "request", "authorize", "audit"],
};

/** In a grant, every project of the organization, also the ones created later. */
export const EVERY_PROJECT = "*";

/** One person or service is rarely given more grants than this. Past it, a grant on every project says it better. */
const MAX_GRANTS = 50;

export const GrantSchema = z
  .strictObject({ project: z.union([ProjectIdSchema, z.literal(EVERY_PROJECT)]), role: RoleSchema })
  .readonly();
export type Grant = z.infer<typeof GrantSchema>;

/**
 * Who a request comes from, once it proved who it is: a person or a service of one organization,
 * and what it may do there. Nobody belongs to two organizations: a second one is a second principal.
 */
export const PrincipalSchema = z
  .strictObject({
    actor: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("person"), id: ActorIdSchema }).readonly(),
      z.object({ kind: z.literal("service"), id: ActorIdSchema }).readonly(),
    ]),
    organization: OrganizationIdSchema,
    grants: z.array(GrantSchema).min(1).max(MAX_GRANTS),
  })
  .readonly();
export type Principal = z.infer<typeof PrincipalSchema>;

/** Where something is done: in one project of an organization, or across the whole organization. */
export type Place = {
  readonly organization: OrganizationId;
  readonly project?: string;
};

/**
 * Whether a principal may do something somewhere. Never in another organization. Across a whole
 * organization only a grant on every project counts: a grant on one project says nothing of the
 * others.
 */
export function mayDo(principal: Principal, action: Action, place: Place): boolean {
  if (place.organization !== principal.organization) return false;
  return principal.grants.some((grant) => {
    const covers = grant.project === EVERY_PROJECT || grant.project === place.project;
    return covers && ALLOWED[grant.role].includes(action);
  });
}
