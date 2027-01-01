import { NAME_OF_REHEARSAL_FINDING, type PrintedByUpdate, type ProjectConfig } from "@boros/application";
import { z } from "zod";
import type { EndOfLimitedCommand } from "../shared/limited-command.ts";

const STATUSES_OF_PASSED_REHEARSAL = ["ok", "absent"];

const AnswerOfDoctorSchema = z.object({
  findings: z.array(
    z.object({
      name: z.string(),
      project: z.string().optional(),
      status: z.string(),
      seen: z.string(),
      said: z.string().optional(),
    }),
  ),
});

export type FindingOfDoctor = z.infer<typeof AnswerOfDoctorSchema>["findings"][number];

type AnswerOfDoctor = { readonly findings: readonly FindingOfDoctor[]; readonly printedAfter: string };

export function parseJsonOrKeepText(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return line;
  }
}

export function findLastAnswerOfDoctor(output: string): AnswerOfDoctor | undefined {
  const lines = output.split("\n");
  const answers = lines.flatMap((line, place) => {
    const read = AnswerOfDoctorSchema.safeParse(parseJsonOrKeepText(line));
    return read.success ? [{ ...read.data, printedAfter: lines.slice(place + 1).join("\n") }] : [];
  });
  return answers.at(-1);
}

function isRehearsalOfGates({ name }: FindingOfDoctor): boolean {
  return name === NAME_OF_REHEARSAL_FINDING;
}

function hasStatusOfPassedRehearsal({ status }: FindingOfDoctor): boolean {
  return STATUSES_OF_PASSED_REHEARSAL.includes(status);
}

function describeFaultInAnswer({ findings, printedAfter }: AnswerOfDoctor): string | undefined {
  const fault =
    findings.find((finding) => isRehearsalOfGates(finding) && !hasStatusOfPassedRehearsal(finding)) ??
    findings.find(({ status }) => status === "wrong");
  return fault && [fault.seen, fault.said, printedAfter].filter(Boolean).join("\n");
}

export function findRefusalOfRehearsal(
  { succeeded, output }: EndOfLimitedCommand,
  project: Pick<ProjectConfig, "id">,
): PrintedByUpdate | undefined {
  const answer = findLastAnswerOfDoctor(output);
  const isRehearsedProject = (finding: FindingOfDoctor) => finding.project === project.id;
  const ownPassed = answer?.findings
    .filter(isRehearsalOfGates)
    .filter(isRehearsedProject)
    .some(hasStatusOfPassedRehearsal);
  if (succeeded && ownPassed) return undefined;
  const fault = answer && describeFaultInAnswer(answer);
  return fault === undefined ? { printed: output, kept: "end" } : { printed: fault, kept: "start" };
}
