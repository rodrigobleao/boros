import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { freemem, platform, totalmem } from "node:os";

/** macOS: `kern.memorystatus_level` is the percentage of memory the system considers available. */
export function fromMemorystatus(level: string): number | null {
  const n = Number(level.trim());
  return Number.isFinite(n) && n >= 0 && n <= 100 ? 1 - n / 100 : null;
}

/** Linux: MemAvailable counts the cache the kernel would free, unlike MemFree. */
export function fromMeminfo(meminfo: string): number | null {
  const kb = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+) kB`, "m").exec(meminfo)?.[1]);
  const total = kb("MemTotal");
  const available = kb("MemAvailable");
  return total > 0 && Number.isFinite(available) ? 1 - available / total : null;
}

/**
 * The share of memory in use, 0..1, as the operating system sees pressure. `os.freemem()` alone is wrong for this:
 * macOS and Linux keep most free memory as reusable cache, so it reports ~99% in use on a healthy machine and the
 * scheduler would never start an agent.
 */
export function memoryInUse(): number {
  try {
    if (platform() === "darwin") {
      const v = fromMemorystatus(
        execFileSync("sysctl", ["-n", "kern.memorystatus_level"], { encoding: "utf8" }),
      );
      if (v !== null) return v;
    }
    if (platform() === "linux") {
      const v = fromMeminfo(readFileSync("/proc/meminfo", "utf8"));
      if (v !== null) return v;
    }
  } catch {
    // Fall back to the portable, pessimistic figure.
  }
  return 1 - freemem() / totalmem();
}
