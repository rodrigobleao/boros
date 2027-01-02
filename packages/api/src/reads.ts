import {
  orderOpenIssues,
  outlinesOf,
  ProjectOutlineSchema,
  quotasOf,
  RuntimeQuotaSchema,
  serviceOf,
  tellWhatIssuesCameTo,
} from "@boros/application";
import { z } from "zod";
import { OK } from "./constants.ts";
import { DEFAULT_SUMMARY_DAYS, projectOf } from "./handlers.ts";
import type { Call, Reply } from "./route.ts";

/** What a screen reads of the boros it talks to, before it reads any work: its projects, its quota, and what it is. */

export const ProjectsSchema = z.object({ projects: z.array(ProjectOutlineSchema) });

export function listProjects(call: Call): Reply {
  return { status: OK, body: { projects: outlinesOf(call.app) } };
}

export const QuotaSchema = z.object({ runtimes: z.array(RuntimeQuotaSchema) });

export async function readQuota(call: Call): Promise<Reply> {
  return { status: OK, body: { runtimes: await quotasOf(call.app) } };
}

/** What this boros is, with its work counted over the days that a summary reads when it is not told. */
export async function describeService(call: Call): Promise<Reply> {
  return { status: OK, body: await serviceOf(call.app, call.running, DEFAULT_SUMMARY_DAYS) };
}

export async function listIssuesFound(call: Call): Promise<Reply> {
  return { status: OK, body: await tellWhatIssuesCameTo(call.app, projectOf(call)) };
}

export async function listIssuesInOrder(call: Call): Promise<Reply> {
  return { status: OK, body: await orderOpenIssues(call.app, projectOf(call)) };
}
