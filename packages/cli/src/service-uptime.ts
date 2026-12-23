import { spawnSync } from "node:child_process";
import { HOURS_PER_DAY, MINUTES_PER_HOUR, SECONDS_PER_MINUTE } from "@boros/kernel";

/** What `ps -o etime=` answers for the time a process has run: `[[dd-]hh:]mm:ss`, with spaces around. */
const ELAPSED = /^(?:(?:(?<days>\d+)-)?(?<hours>\d+):)?(?<minutes>\d+):(?<seconds>\d+)$/;

const SECONDS_PER_HOUR = MINUTES_PER_HOUR * SECONDS_PER_MINUTE;

const SECONDS_PER_DAY = HOURS_PER_DAY * SECONDS_PER_HOUR;

/** How many seconds an answer of ps says, or undefined when it says something else. */
function elapsedSeconds(answer: string): number | undefined {
  const parts = ELAPSED.exec(answer.trim())?.groups;
  if (!parts) return undefined;
  const days = Number(parts["days"] ?? 0);
  const hours = Number(parts["hours"] ?? 0);
  const minutes = Number(parts["minutes"]);
  const seconds = Number(parts["seconds"]);
  return days * SECONDS_PER_DAY + hours * SECONDS_PER_HOUR + minutes * SECONDS_PER_MINUTE + seconds;
}

function counted(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

/** A time in plain words: days, hours and minutes that are not zero, or the seconds below one minute. */
function inWords(total: number): string {
  if (total < SECONDS_PER_MINUTE) return counted(total, "second");
  const units: [number, string][] = [
    [Math.floor(total / SECONDS_PER_DAY), "day"],
    [Math.floor((total % SECONDS_PER_DAY) / SECONDS_PER_HOUR), "hour"],
    [Math.floor((total % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE), "minute"],
  ];
  return units
    .filter(([count]) => count > 0)
    .map(([count, unit]) => counted(count, unit))
    .join(" ");
}

/**
 * How long the process with that pid has run, as the system that started it counts, in a line such
 * as `running for 3 hours 12 minutes`; undefined when ps fails or answers what it does not read.
 */
export function uptimeLine(ps: string, pid: string): string | undefined {
  const done = spawnSync(ps, ["-o", "etime=", "-p", pid], { encoding: "utf8" });
  if (done.status !== 0) return undefined;
  const seconds = elapsedSeconds(done.stdout);
  return seconds === undefined ? undefined : `running for ${inWords(seconds)}`;
}
