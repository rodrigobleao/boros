import { GateNameSchema, OrganizationIdSchema, ProjectIdSchema } from "@boros/kernel";
import { z } from "zod";
import type { Application } from "../ports.ts";
import { ImproveSchema } from "../project/improve.ts";
import type { ProjectConfig } from "../project/project.ts";

/** A repository of a forge, as its owner and its name: what an address of that forge is made from. */
const AtForge = z.object({ repository: z.string() });

/**
 * A project as it is shown to whoever asks work of it: what it is called, and what a screen has to
 * know to draw the work of the project. It is made from the file of the project and holds nothing
 * of the machine: no folder, no command, no variable, no address that takes a secret and no program
 * that hands one over.
 */
export const ProjectOutlineSchema = z.object({
  id: ProjectIdSchema,
  organization: OrganizationIdSchema,
  /** The branch that the work of the project enters. */
  trunk: z.string(),
  /** Whether that branch follows one of a remote, where the project is kept besides boros. */
  followsRemote: z.boolean(),
  /** The gates that a change of the project has to pass, by the names that its events say. */
  gates: z.array(GateNameSchema),
  /** Present when work is asked of the project in issues: where, and under which label. */
  issues: AtForge.extend({ label: z.string() }).optional(),
  /** Present when a change of the project has to pass checks that run where its remote is. */
  checks: AtForge.optional(),
  /** Present when each change of the project is recorded in a pull request. */
  pullRequests: AtForge.optional(),
  /** Present when boros asks work of the project by itself: how much in a day, and how many at once. */
  improve: ImproveSchema.optional(),
  /** Whether the end of each stream of the project is told somewhere outside boros. */
  notices: z.boolean(),
});
export type ProjectOutline = z.infer<typeof ProjectOutlineSchema>;

/** What is shown of a project. Each part is copied by name, so a new key of the file is shown only when it is added here. */
export function outlineOf(project: ProjectConfig): ProjectOutline {
  const { id, organization, trunk, issues, checks, pullRequests, improve } = project;
  return {
    id,
    organization,
    trunk,
    followsRemote: project.remote !== undefined,
    gates: project.gates.map((gate) => gate.name),
    ...(issues ? { issues: { repository: issues.repository, label: issues.label } } : {}),
    ...(checks ? { checks: { repository: checks.repository } } : {}),
    ...(pullRequests ? { pullRequests: { repository: pullRequests.repository } } : {}),
    ...(improve ? { improve } : {}),
    notices: project.notices !== undefined,
  };
}

/** The projects that this boros works on, in the order it was given them. */
export function outlinesOf(app: Pick<Application, "projects">): ProjectOutline[] {
  return app.projects.all().map(outlineOf);
}
