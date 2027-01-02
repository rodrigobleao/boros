import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { OUTPUT_FILE } from "@boros/jobs";
import { describe, expect, it } from "vitest";
import { REQUEST_FILE } from "../constants.ts";
import { placeOfRuns } from "../testing/place-of-runs.ts";

const place = placeOfRuns();

describe("the session that the folder of a run keeps", () => {
  it("is left, with the files of the workspace, to the start after a first run that was killed in its middle", async () => {
    const runtime = place.borosStartedAgain();
    const asked = place.askFor("say:session-of-killed count hang");
    const counted = join(asked.workspace.path, "count.txt");
    const lost = expect(runtime.start(asked)).rejects.toThrow("ended by the signal SIGKILL");
    await expect.poll(() => existsSync(counted), { timeout: 20_000, interval: 25 }).toBe(true);
    const job: unknown = JSON.parse(readFileSync(join(runtime.folderOfRun(asked.run), "job.json"), "utf8"));
    const pid = typeof job === "object" && job !== null && "pid" in job ? Number(job.pid) : Number.NaN;
    process.kill(pid, "SIGKILL");
    await lost;

    const session = await place.borosStartedAgain().findKeptSession(asked.run);
    expect(session).toBe("session-of-killed");
    await place.borosStartedAgain().start({ ...asked, instructions: "count", session });
    expect(readFileSync(counted, "utf8")).toBe("xx");
    const request = readFileSync(join(runtime.folderOfRun(asked.run), REQUEST_FILE), "utf8");
    expect(JSON.parse(request)).toMatchObject({ session: "session-of-killed" });
  });

  it("is the new one once the one that was picked up was gone", async () => {
    const runtime = place.borosStartedAgain();
    const asked = place.askFor("say:gone die");
    await expect(runtime.start(asked)).rejects.toThrow("ended without a report");
    await runtime.start({ ...asked, instructions: "say:gone say:new", session: "gone" });
    expect(await runtime.findKeptSession(asked.run)).toBe("new");
  });

  it("does not end the run when it cannot be written, and is told in what the run printed", async () => {
    const runtime = place.borosStartedAgain();
    const asked = place.askFor("block-session say:session-a count");
    const report = await runtime.start(asked);

    expect(report.ending.kind).toBe("answered");
    expect(readFileSync(join(asked.workspace.path, "count.txt"), "utf8")).toBe("x");
    expect(readFileSync(join(runtime.folderOfRun(asked.run), OUTPUT_FILE), "utf8")).toMatch(
      /^The session of the run was not kept in its folder: EISDIR: [^\n]+\n/m,
    );
  });
});
