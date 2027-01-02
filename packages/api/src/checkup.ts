import { canWork, checkUp, PublicFindingSchema, publicOf } from "@boros/application";
import { z } from "zod";
import { OK } from "./constants.ts";
import type { Call, Reply } from "./route.ts";

/**
 * What a look at the installation answers: whether boros can work, and every finding as it may
 * leave the machine. A finding that is of one project names it, and the others are of the
 * installation as a whole.
 */
export const CheckupSchema = z.object({ canWork: z.boolean(), findings: z.array(PublicFindingSchema) });

/**
 * Looks at the whole installation: the machine, and every project that this boros works on. A
 * screen that sets boros up shows one list, and most of it is of no project at all. Nothing is
 * changed and nothing is spent, so it may be asked as often as the screen is opened.
 *
 * The findings lose here what only the command line shows: the paths of the machine, and what a
 * program or a file said. What is left is the sentences that boros wrote.
 */
export async function checkInstallation({ app }: Call): Promise<Reply> {
  const { policy, isolation, writtenIsolation } = app;
  const installed = { projects: app.projects.all(), policy, isolation, writtenIsolation };
  const findings = await checkUp(app.parts, installed);
  return { status: OK, body: { canWork: canWork(findings), findings: findings.map(publicOf) } };
}
