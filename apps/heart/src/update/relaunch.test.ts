import { spawn } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";

/**
 * launchd as the relaunch sees it. The job is loaded; `bootout` kills the job's whole process group and returns
 * before the job is gone; `bootstrap` fails while it is still there, and once more after it (error 37).
 */
function fakeLaunchctl(dir: string): string {
  const file = join(dir, "launchctl");
  writeFileSync(
    file,
    `#!/bin/sh
dir='${dir}'
case "$1" in
  print) [ -f "$dir/loaded" ] ;;
  bootout)
    kill -KILL -"$(cat "$dir/job.pid")"
    (sleep 1; rm -f "$dir/loaded") >/dev/null 2>&1 &
    ;;
  bootstrap)
    if [ -f "$dir/loaded" ]; then echo "Bootstrap failed: 5: Input/output error" >&2; exit 5; fi
    if [ ! -f "$dir/refused" ]; then touch "$dir/refused"; echo "Bootstrap failed: 37" >&2; exit 37; fi
    touch "$dir/loaded" "$dir/bootstrapped"
    ;;
esac
`,
  );
  chmodSync(file, 0o755);
  return file;
}

describe("relaunching the heart's agent", { timeout: 60_000 }, () => {
  it("leaves the agent loaded although the bootout kills the process that asked for it", async () => {
    const dir = tempDir("relaunch");
    writeFileSync(join(dir, "loaded"), "");
    const log = join(dir, "logs", "release-move.log");
    const service = { label: "dev.boros.heart", plist: join(dir, "heart.plist"), domain: "gui/501" };
    const options = { log, launchctl: fakeLaunchctl(dir), delaySeconds: 0 };
    // The "heart": the leader of the job's process group, which asks for its own relaunch and keeps running.
    const code = `
      import { writeFileSync } from "node:fs";
      import { relaunchDetached } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, "service.ts")).href)};
      writeFileSync(${JSON.stringify(join(dir, "job.pid"))}, String(process.pid));
      relaunchDetached(${JSON.stringify(service)}, ${JSON.stringify(options)});
      setInterval(() => {}, 1000);
    `;
    const heart = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], {
      cwd: join(import.meta.dirname, "../.."),
      detached: true,
      stdio: "ignore",
    });
    const signal = await new Promise((resolve) => heart.once("exit", (_code, s) => resolve(s)));
    expect(signal).toBe("SIGKILL");

    const done = () => existsSync(log) && readFileSync(log, "utf8").includes("bootstrap done");
    for (let i = 0; i < 400 && !done(); i++) await new Promise((r) => setTimeout(r, 50));
    expect(existsSync(join(dir, "bootstrapped"))).toBe(true);
    expect(existsSync(join(dir, "loaded"))).toBe(true);
    expect(readFileSync(log, "utf8")).toContain("bootstrap failed (try 1): Bootstrap failed: 37");
  });
});
