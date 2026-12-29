import { headersOf, type Reach } from "../shared/rest.ts";
import { type LogOfCheck, readLog, sayWhyLogIsUnreadable, type UnreadableLog } from "./log-tail.ts";

const NO_LOG_STATUSES: ReadonlySet<number> = new Set([404, 410]);
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

function findAddressOfLog(pointed: Response, api: string): URL | UnreadableLog {
  const location = pointed.headers.get("location");
  if (!location || !URL.canParse(location, api))
    return { kind: "unreadable", why: "GitHub pointed to no address that can be read" };
  const address = new URL(location, api);
  if (address.protocol !== new URL(api).protocol)
    return { kind: "unreadable", why: "GitHub pointed to an address that is not reached the way its API is" };
  return address;
}

export async function fetchLogOfActionsJob(
  reach: Reach,
  repository: string,
  id: number,
): Promise<LogOfCheck> {
  const signal = AbortSignal.timeout(reach.timeoutMs);
  const asked = `${reach.api}/repos/${repository}/actions/jobs/${id}/logs`;
  const pointed = await fetch(asked, { headers: headersOf(reach), redirect: "manual", signal }).catch(
    (thrown: unknown) => sayWhyLogIsUnreadable(thrown, "GitHub gave no answer"),
  );
  if (!(pointed instanceof Response)) return pointed;
  if (NO_LOG_STATUSES.has(pointed.status)) return { kind: "absent" };
  if (!REDIRECT_STATUSES.has(pointed.status))
    return { kind: "unreadable", why: `GitHub answered ${pointed.status}` };
  const address = findAddressOfLog(pointed, reach.api);
  if (!(address instanceof URL)) return address;
  const log = await fetch(address, { redirect: "error", signal }).catch((thrown: unknown) =>
    sayWhyLogIsUnreadable(thrown, "its download failed"),
  );
  if (!(log instanceof Response)) return log;
  if (NO_LOG_STATUSES.has(log.status)) return { kind: "absent" };
  if (!log.ok) return { kind: "unreadable", why: `its download was answered with ${log.status}` };
  return readLog(log.body);
}
