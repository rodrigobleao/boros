import { parse } from "yaml";
import { z } from "zod";

const VariablesSchema = z.record(z.string(), z.unknown());

const LevelSchema = z.enum(["read", "write", "none"]);

const PermissionsSchema = z.union([z.string(), z.record(z.string(), LevelSchema)]);

const StepSchema = z.object({
  uses: z.string().optional(),
  run: z.string().optional(),
  shell: z.string().optional(),
  with: VariablesSchema.optional(),
  env: VariablesSchema.optional(),
});

const JobSchema = z.object({
  uses: z.string().optional(),
  secrets: z.unknown().optional(),
  permissions: PermissionsSchema.optional(),
  env: VariablesSchema.optional(),
  steps: z.array(StepSchema).optional(),
});

const EventsSchema = z.union([z.string(), z.array(z.string()), z.record(z.string(), z.unknown())]);

const WorkflowSchema = z.object({
  on: EventsSchema,
  permissions: PermissionsSchema.optional(),
  env: VariablesSchema.optional(),
  jobs: z.record(z.string(), JobSchema),
});

export type Step = z.infer<typeof StepSchema>;
export type Job = z.infer<typeof JobSchema>;
export type Workflow = z.infer<typeof WorkflowSchema> & Readonly<{ document: unknown }>;
export type Permissions = z.infer<typeof PermissionsSchema>;

export type ReadWorkflow = { workflow: Workflow } | { unreadable: string };

export function readWorkflow(text: string): ReadWorkflow {
  let document: unknown;
  try {
    document = parse(text);
  } catch (error) {
    return { unreadable: String(error) };
  }
  const workflow = WorkflowSchema.safeParse(document);
  if (!workflow.success) {
    const issues = workflow.error.issues.map(
      (issue) => `${issue.path.join(".") || "the top level"}: ${issue.message}`,
    );
    return { unreadable: issues.join("; ") };
  }
  return { workflow: { ...workflow.data, document } };
}

const SCRIPT_INPUTS_OF_AN_ACTION = ["script", "args", "entrypoint", "cmd"];

export function scriptTextsOfStep(step: Step): string[] {
  const texts = [step.run, step.shell];
  for (const key of SCRIPT_INPUTS_OF_AN_ACTION) {
    const given = step.with?.[key];
    if (typeof given === "string") texts.push(given);
  }
  return texts.filter((text) => text !== undefined);
}

export function stepsOfJobs(workflow: Workflow): Array<Readonly<{ jobName: string; step: Step }>> {
  return Object.entries(workflow.jobs).flatMap(([jobName, job]) =>
    (job.steps ?? []).map((step) => ({ jobName, step })),
  );
}

export function eventsThatStartWorkflow(workflow: Workflow): string[] {
  const { on } = workflow;
  if (typeof on === "string") return [on];
  return Array.isArray(on) ? on : Object.keys(on);
}

const EXPRESSION = /\$\{\{(.*?)\}\}/gs;

export function expressionsIn(text: string): string[] {
  return [...text.matchAll(EXPRESSION)].map(([, inside = ""]) => inside.trim());
}

export function textsOfDocument(document: unknown): string[] {
  if (typeof document === "string") return [document];
  if (typeof document === "object" && document !== null)
    return Object.values(document).flatMap(textsOfDocument);
  return [];
}

export function variablesOfWorkflow(workflow: Workflow): Array<[string, unknown]> {
  const jobs = Object.values(workflow.jobs);
  return [
    ...Object.entries(workflow.env ?? {}),
    ...jobs.flatMap((job) => Object.entries(job.env ?? {})),
    ...jobs.flatMap((job) => (job.steps ?? []).flatMap((step) => Object.entries(step.env ?? {}))),
  ];
}

export function permissionGrantsOfWorkflow(workflow: Workflow): Permissions[] {
  const ofJobs = Object.values(workflow.jobs).flatMap((job) =>
    job.permissions === undefined ? [] : [job.permissions],
  );
  return workflow.permissions === undefined ? ofJobs : [workflow.permissions, ...ofJobs];
}
