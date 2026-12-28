import { canWork, checkUp, type Examinable, type Finding } from "@boros/application";
import { EXIT_FAILED, EXIT_OK } from "../constants.ts";
import { partsOf } from "../doctor/doctor-parts.ts";
import { type FilesNamed, readFiles } from "../installation/doctor-files.ts";
import { waitForSignalToStop } from "../installation/stop.ts";
import { rehearseProjectsOnTheirTrunk } from "./trunk-rehearsals.ts";

/** How each finding is marked at the start of its line, in letters that read without any colour. */
const MARKS = { ok: "ok", warn: "WARN", wrong: "WRONG", absent: "--" } as const;

/** The width of the mark with the space after it, and of the name of what was looked at with its project. */
const MARK_COLUMN_CHARS = 7;
const NAME_COLUMN_CHARS = 28;

/** What stands before each line under a finding: the width of the mark, so that the names stay in one column. */
const UNDER = " ".repeat(MARK_COLUMN_CHARS);

function linesOf(finding: Finding): string[] {
  const label = finding.project === undefined ? finding.name : `${finding.name} (${finding.project})`;
  const line = `${MARKS[finding.status].padEnd(MARK_COLUMN_CHARS)}${label.padEnd(NAME_COLUMN_CHARS)} ${finding.seen}`;
  if (!("advice" in finding)) return [line];
  return [
    line,
    ...(finding.where === undefined ? [] : [`${UNDER}at: ${finding.where}`]),
    ...(finding.said ? finding.said.split("\n").map((said) => `${UNDER}said: ${said}`) : []),
    `${UNDER}do: ${finding.advice}`,
  ];
}

/** What a look found, a line for each finding, and a last line with the counts and what they mean. */
export function doctorLines(findings: readonly Finding[]): string[] {
  const count = (status: Finding["status"]) => findings.filter((finding) => finding.status === status).length;
  const counts = `${findings.length} looked at: ${count("ok")} ok, ${count("warn")} warn, ${count("wrong")} wrong, ${count("absent")} absent.`;
  const verdict = canWork(findings)
    ? "boros has what it needs here."
    : "boros cannot work here until what is WRONG is put right.";
  return [...findings.flatMap(linesOf), "", `${counts} ${verdict}`];
}

export type DoctorAsked = FilesNamed & {
  readonly json: boolean;
  readonly rehearse?: boolean | undefined;
  /** The address of the command line, or the default: where boros listens when no service is installed. */
  readonly listen: string;
};

export async function doctor(
  asked: DoctorAsked,
  say: (line: string) => void,
  parts: readonly Examinable[] = partsOf(asked.dataDir, asked.listen),
): Promise<number> {
  const read = readFiles(asked);
  const findings = [
    ...read.findings,
    ...(await checkUp(parts, read.installed)),
    ...(asked.rehearse
      ? await rehearseProjectsOnTheirTrunk(asked.dataDir, read.installed, waitForSignalToStop())
      : []),
  ];
  const works = canWork(findings);
  for (const line of asked.json ? [JSON.stringify({ canWork: works, findings })] : doctorLines(findings))
    say(line);
  return works ? EXIT_OK : EXIT_FAILED;
}
