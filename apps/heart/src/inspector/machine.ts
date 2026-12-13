import { join } from "node:path";
import { archiveIn } from "../archive/archive";
import { CATEGORIES, type Category, formatBytes } from "../janitor/footprint";
import { localProbe } from "./probe";
import { defineTool, type InspectorContext } from "./types";

/** The folders each footprint category measures, as the heart resolves them. */
function folders(ctx: InspectorContext): Record<Category, string> {
  const p = ctx.paths;
  return {
    worktrees: p.worktrees,
    stores: p.stores,
    temp: `${join(p.home, "tmp")} and the agent runtimes' temporary folders`,
    transcripts: p.transcripts,
    logs: `${p.logs} and ${p.heartLogs}`,
  };
}

const gb = (n: number | null): string => (n === null ? "unknown" : `${n.toFixed(1)} GB`);
const pct = (n: number): string => `${Math.round(n * 100)}%`;

const inspectMachine = defineTool({
  name: "inspect_machine",
  description:
    "Show the machine boros runs on: free disk for the data folder and the projects folder, boros's disk footprint by folder (as the janitor last measured it), CPU load and memory in use.",
  input: {},
  run(ctx) {
    const machine = ctx.machine ?? localProbe;
    const { home, devRoot } = ctx.paths;
    const settings = ctx.settings();
    const { signals } = ctx.scheduling.load();
    const lines = [
      `Free disk: data folder ${home}: ${gb(machine.freeDiskGb(home))}; projects folder ${devRoot}: ${gb(machine.freeDiskGb(devRoot))}.`,
    ];
    const f = ctx.footprint();
    if (!f) lines.push("Footprint: not measured yet (the janitor has not swept since boot).");
    else {
      lines.push(
        `Footprint: ${formatBytes(f.total)} in all, measured ${f.at}; budget ${settings.disk.budgetGb} GB.`,
      );
      const where = folders(ctx);
      for (const c of CATEGORIES) lines.push(`- ${c}: ${formatBytes(f.bytes[c])} (${where[c]})`);
      // The archive is never deleted, so the janitor keeps it outside the total and the budget (HEART-162).
      if (f.archive !== undefined) {
        lines.push(
          `- archive: ${formatBytes(f.archive)} (${archiveIn(home)}), kept outside the total and the budget`,
        );
      }
    }
    lines.push(
      `CPU load: ${pct(signals.cpu)} (new cards wait from ${pct(settings.scheduler.cpuLimit)}).`,
      `Memory in use: ${pct(signals.memory)} (new cards wait from ${pct(settings.scheduler.memoryLimit)}).`,
    );
    return lines.join("\n");
  },
});

export const machineTools = [inspectMachine];
