import { type LogReading, NO_LOG, readLog } from "./log-tail.ts";
import { headersOf, type Reach } from "./rest.ts";

/**
 * What a check printed, read as it comes and cut as it is read. GitHub answers with the address of
 * the log and not with the log: that address is read without the secret, and only when it is
 * reached the way the API is. Nothing when the log cannot be had: what is said of the check stands
 * without it.
 */
export async function fetchLogOfActionsJob(
  reach: Reach,
  repository: string,
  id: number,
): Promise<LogReading> {
  const signal = AbortSignal.timeout(reach.timeoutMs);
  const asked = `${reach.api}/repos/${repository}/actions/jobs/${id}/logs`;
  const pointed = await fetch(asked, { headers: headersOf(reach), redirect: "manual", signal }).catch(
    () => undefined,
  );
  const location = pointed?.headers.get("location");
  if (!location) return NO_LOG;
  const address = new URL(location, reach.api);
  if (address.protocol !== new URL(reach.api).protocol) return NO_LOG;
  const log = await fetch(address, { redirect: "error", signal }).catch(() => undefined);
  if (!log?.ok) return NO_LOG;
  return readLog(log.body);
}
