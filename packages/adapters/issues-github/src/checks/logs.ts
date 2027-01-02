import { ForgeGaveNoAnswer } from "@boros/application";
import { hasGitHubGivenNoAnswer, headersOf, type Reach, readWordsOfRefusal } from "../shared/rest.ts";
import { type LogOfCheck, readLog, type UnansweredLog, type UnreadableLog } from "./log-tail.ts";

const NO_LOG_STATUSES: ReadonlySet<number> = new Set([404, 410]);
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

const TIME_LIMIT_ERROR_NAME = "TimeoutError";
const DOWNLOAD_FAILED = "its download failed";

type TellNoLog = (why: string) => UnansweredLog;

function findAddressOfLog(pointed: Response, api: string): URL | UnreadableLog {
  const location = pointed.headers.get("location");
  if (!location || !URL.canParse(location, api))
    return { kind: "unreadable", why: "GitHub pointed to no address that can be read" };
  const address = new URL(location, api);
  if (address.protocol !== new URL(api).protocol)
    return { kind: "unreadable", why: "GitHub pointed to an address that is not reached the way its API is" };
  return address;
}

function sayWhyNoLogCame(thrown: unknown, unlessOutOfTime: string): string {
  const isOutOfTime = Reflect.get(Object(thrown), "name") === TIME_LIMIT_ERROR_NAME;
  return isOutOfTime ? "the time to read it ran out" : unlessOutOfTime;
}

async function tellLogNotGiven(
  tellNoLog: TellNoLog,
  answer: Response,
  why: string,
): Promise<UnreadableLog | UnansweredLog> {
  const said = await readWordsOfRefusal(answer);
  return hasGitHubGivenNoAnswer(answer, said) ? tellNoLog(why) : { kind: "unreadable", why };
}

async function downloadLog(tellNoLog: TellNoLog, address: URL, signal: AbortSignal): Promise<LogOfCheck> {
  const log = await fetch(address, { redirect: "manual", signal }).catch((thrown: unknown) =>
    tellNoLog(sayWhyNoLogCame(thrown, DOWNLOAD_FAILED)),
  );
  if (!(log instanceof Response)) return log;
  if (NO_LOG_STATUSES.has(log.status)) return { kind: "absent" };
  if (REDIRECT_STATUSES.has(log.status)) return { kind: "unreadable", why: DOWNLOAD_FAILED };
  if (!log.ok) return tellLogNotGiven(tellNoLog, log, `its download was answered with ${log.status}`);
  return readLog(log.body).catch((thrown: unknown) =>
    tellNoLog(sayWhyNoLogCame(thrown, "its download broke off in the middle")),
  );
}

export async function fetchLogOfActionsJob(
  reach: Reach,
  repository: string,
  id: number,
): Promise<LogOfCheck> {
  const signal = AbortSignal.timeout(reach.timeoutMs);
  const path = `/repos/${repository}/actions/jobs/${id}/logs`;
  const tellNoLog = (why: string): UnansweredLog => {
    const told = `GitHub did not hand over the log that GET ${path} asks for: ${why}`;
    return { kind: "unanswered", silence: new ForgeGaveNoAnswer(told) };
  };
  const asking = { headers: headersOf(reach), redirect: "manual", signal } as const;
  const pointed = await fetch(`${reach.api}${path}`, asking).catch((thrown: unknown) =>
    tellNoLog(sayWhyNoLogCame(thrown, "GitHub gave no answer")),
  );
  if (!(pointed instanceof Response)) return pointed;
  if (NO_LOG_STATUSES.has(pointed.status)) return { kind: "absent" };
  if (!REDIRECT_STATUSES.has(pointed.status))
    return tellLogNotGiven(tellNoLog, pointed, `GitHub answered ${pointed.status}`);
  const address = findAddressOfLog(pointed, reach.api);
  return address instanceof URL ? downloadLog(tellNoLog, address, signal) : address;
}
