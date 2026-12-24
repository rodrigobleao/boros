import { canWork, checkUp, type Examinable, type Finding } from "@boros/application";
import { EXIT_FAILED, EXIT_OK } from "./constants.ts";
import { type FilesNamed, readFiles } from "./doctor-files.ts";
import { partsOf } from "./doctor-parts.ts";

/** How each finding is marked at the start of its line, in letters that read without any colour. */
const MARKS = { ok: "ok", wrong: "WRONG", absent: "--" } as const;

/** The width of the mark with the space after it, and of the name of what was looked at with its project. */
const MARK_COLUMN_CHARS = 7;
const NAME_COLUMN_CHARS = 28;

/** What stands before each line under a finding: the width of the mark, so that the names stay in one column. */
const UNDER = " ".repeat(MARK_COLUMN_CHARS);

/**
 * One finding as the command line shows it: a line with its mark, what was looked at and what was
 * seen. Under a wrong one, where it is on this machine, what a program or a file said of it, and
 * what to do.
 */
function linesOf(finding: Finding): string[] {
  const label = finding.project === undefined ? finding.name : `${finding.name} (${finding.project})`;
  const line = `${MARKS[finding.status].padEnd(MARK_COLUMN_CHARS)}${label.padEnd(NAME_COLUMN_CHARS)} ${finding.seen}`;
  if (finding.status !== "wrong") return [line];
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
  const counts = `${findings.length} looked at: ${count("ok")} ok, ${count("wrong")} wrong, ${count("absent")} absent.`;
  const verdict = canWork(findings)
    ? "boros has what it needs here."
    : "boros cannot work here until what is WRONG is put right.";
  return [...findings.flatMap(linesOf), "", `${counts} ${verdict}`];
}

export type DoctorAsked = FilesNamed & {
  readonly json: boolean;
  /** The address of the command line, or the default: where boros listens when no service is installed. */
  readonly listen: string;
};

/**
 * `boros doctor`: looks at this machine and at this installation, says what it found, and ends with
 * the status that says whether boros can work. It reads, and changes nothing: it makes no data
 * folder and opens no database. A project file or a policy file that cannot be read is one more
 * thing that is wrong, and everything that does not need it is still looked at.
 */
export async function doctor(
  asked: DoctorAsked,
  say: (line: string) => void,
  parts: readonly Examinable[] = partsOf(asked.dataDir, asked.listen),
): Promise<number> {
  const read = readFiles(asked);
  const findings = [...read.findings, ...(await checkUp(parts, read.installed))];
  const works = canWork(findings);
  for (const line of asked.json ? [JSON.stringify({ canWork: works, findings })] : doctorLines(findings))
    say(line);
  return works ? EXIT_OK : EXIT_FAILED;
}
