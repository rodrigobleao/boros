import { COULD_NOT_TELL_LINE } from "./constants.ts";
import { headersOf, type Reach } from "./rest.ts";

/**
 * What GitHub writes, in a line that says an error, in the log of a job that it ended for running
 * past its own time limit. It lists such a job as cancelled, and the job did judge the work: the
 * work hangs, or is too slow.
 */
const TIME_LIMIT_WORDS = "exceeded the maximum execution time";

/** The instant that starts each line of a log of GitHub, which says nothing to whoever reads why it failed. */
const STAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z /gm;

/** What starts the colours and styles that programs write for a terminal. A reader of a log needs none. */
const ESCAPE = String.fromCharCode(27);
const STYLE = new RegExp(`${ESCAPE}\\[[\\d;]*m`, "g");

/** How GitHub starts a line that says an error. The last one of a log ends the step that failed. */
const ERROR_MARK = "##[error]";

/** Where one line of a log ends, whichever way the machine of the job ends its lines. */
const LINE_END = /\r?\n/;

/**
 * What a check printed up to the error that ended it. After that line GitHub prints what it tidies
 * up, which is long and says nothing of why the check failed: left in, it would be the end of the
 * log, and the end is what is kept. A log that marks no error is kept whole.
 */
export function upToFailure(log: string): string {
  const lines = log.split("\n");
  const last = lines.findLastIndex((line) => line.startsWith(ERROR_MARK));
  return last < 0 ? log : `${lines.slice(0, last + 1).join("\n")}\n`;
}

/** Whether the log of a job says that the forge ended it for running past its time limit. */
export function ranOutOfTime(log: string): boolean {
  return log.split("\n").some((line) => line.startsWith(ERROR_MARK) && line.includes(TIME_LIMIT_WORDS));
}

/** Whether the log of a job says, on a line of its own, that the gate it ran could tell nothing. */
export function couldTellNothing(log: string): boolean {
  return log.split(LINE_END).some((line) => line === COULD_NOT_TELL_LINE);
}

/**
 * What a check printed, without the instants that start its lines and without colours. GitHub
 * answers with the address of the log and not with the log: that address is read without the
 * secret, and only when it is reached the way the API is. Nothing when the log cannot be had: what
 * is said of the check stands without it.
 */
export async function logOf(reach: Reach, repository: string, id: number): Promise<string> {
  const signal = AbortSignal.timeout(reach.timeoutMs);
  const asked = `${reach.api}/repos/${repository}/actions/jobs/${id}/logs`;
  const pointed = await fetch(asked, { headers: headersOf(reach), redirect: "manual", signal }).catch(
    () => undefined,
  );
  const location = pointed?.headers.get("location");
  if (!location) return "";
  const address = new URL(location, reach.api);
  // unobservable: a test has no address of the other kind that would answer
  if (address.protocol !== new URL(reach.api).protocol) return "";
  const log = await fetch(address, { redirect: "error", signal }).catch(() => undefined);
  if (!log?.ok) return "";
  return (await log.text()).replaceAll(STAMP, "").replaceAll(STYLE, "");
}
