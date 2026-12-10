import { deployRecord } from "../update/updater";
import { localProbe } from "./probe";
import { defineTool, type InspectorContext } from "./types";

/** The updater's state in words: what it waits for, or that nothing is due. */
function updaterState(ctx: InspectorContext): string {
  const u = ctx.updater;
  const at = (ms: number) => new Date(ms).toISOString();
  const channel = u.onRelease() ? "follows release tags (ADR 0042)" : "runs main (no release checkout yet)";
  const drain = u.drain();
  const batch = u.batch();
  const urgent = u.urgency();
  const parts = [channel];
  if (drain)
    parts.push(`draining since ${at(drain.since)}, checkpoints running cards at ${at(drain.deadline)}`);
  else if (batch)
    parts.push(
      `${batch.merges} change(s) collected since ${at(batch.since)}, applying at ${at(batch.applyAt)}${urgent ? ` or sooner: ${urgent}` : ""}`,
    );
  else if (u.isPending()) parts.push(`an update is pending${urgent ? `: ${urgent}` : ""}`);
  else parts.push("no update is due");
  parts.push(u.holding() ? "holding new cards until the restart" : "not holding new cards");
  const blocked = ctx.db.kvGet("update.blocked");
  if (blocked) parts.push(`refuses ${blocked.slice(0, 12)}, which failed before`);
  return parts.join("; ");
}

const inspectHeart = defineTool({
  name: "inspect_heart",
  description:
    "Show the heart itself: the version and commit it runs, the checkout's commit, origin/main's commit as last fetched (no fetch is made) and how many commits the checkout is behind it, the updater's state and the last deploy record.",
  input: {},
  async run(ctx) {
    const machine = ctx.machine ?? localProbe;
    const repo = ctx.paths.repo;
    const build = await ctx.build();
    const head = await machine.git(repo, ["rev-parse", "HEAD"]);
    const main = await machine.git(repo, ["rev-parse", "--verify", "--quiet", "refs/remotes/origin/main"]);
    const behind = head && main ? await machine.git(repo, ["rev-list", "--count", `${head}..${main}`]) : null;
    const deploy = deployRecord(ctx.paths.home);
    const lines = [
      `Running: version ${build.version}, commit ${build.commit ?? "unknown"} (as booted).`,
      `Checkout ${repo}: commit ${head ?? "unreadable"}${build.commit && head && head !== build.commit ? " (moved since boot: the update applies it at the next restart)" : ""}.`,
      `origin/main as last fetched: ${main ?? "no such ref"}; the checkout is ${behind === null ? "an unknown number of" : behind} commit(s) behind it.`,
      `Updater: ${updaterState(ctx)}.`,
      deploy
        ? `Last deploy: ${JSON.stringify(deploy)}`
        : "Last deploy: no record (none yet, or the last update proved healthy and its record was cleared).",
    ];
    return lines.join("\n");
  },
});

export const heartTools = [inspectHeart];
