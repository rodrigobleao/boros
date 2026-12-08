import type { Line, Report } from "./markdown";

export interface Task {
  id: string;
  line: number;
  /** The story number of its [US<n>] marker. */
  story?: number;
  description: string;
}

export type PhaseKind = "setup" | "foundational" | "story" | "polish";

export interface Phase {
  kind: PhaseKind;
  /** The story number of a story phase. */
  story?: number;
  title: string;
  /** Line of the phase's heading in tasks.md. */
  line: number;
  tasks: Task[];
}

const SECTION = /^##?\s+(.*)$/;
const PHASE = /^Phase\s+\w+\s*:\s*(.+)$/i;
const CHECKBOX = /^\s*-\s+\[[ xX]\]\s+(.*)$/;
const TASK = /^(T\d+)\s+(.*)$/;
const MARKER = /^\[([^\]]*)\]\s*/;

/** The phases of a tasks.md and their task lines. */
export function parsePhases(lines: Line[], report: Report): Phase[] {
  const phases: Phase[] = [];
  const ids = new Map<string, number>();
  let phase: Phase | undefined;

  for (const { number, text } of lines) {
    const section = SECTION.exec(text)?.[1];
    if (section !== undefined) {
      const name = PHASE.exec(section)?.[1];
      phase = name === undefined ? undefined : toPhase(name, number);
      if (phase) phases.push(phase);
      else if (name !== undefined)
        report(number, `unknown phase "${name}": expected Setup, Foundational, User Story <n> or Polish`);
      continue;
    }
    const checkbox = CHECKBOX.exec(text)?.[1];
    if (checkbox === undefined) continue;
    const [, id, rest = ""] = TASK.exec(checkbox) ?? [];
    if (!phase) {
      if (id) report(number, `task ${id} is outside a phase`);
      continue;
    }
    if (!id) {
      report(number, `a task line needs an id like T001: "${checkbox}"`);
      continue;
    }
    const first = ids.get(id);
    if (first !== undefined) report(number, `duplicate task id ${id}, first used on line ${first}`);
    else ids.set(id, number);
    phase.tasks.push(toTask(id, rest, number, report));
  }

  const seen = new Set<string>();
  for (const p of phases) {
    const key = `${p.kind} ${p.story ?? ""}`;
    if (seen.has(key)) report(p.line, `phase "${p.title}" repeats an earlier phase`);
    seen.add(key);
  }
  return phases;

  function toPhase(name: string, line: number): Phase | undefined {
    // The priority and the MVP and warning signs are notes on the heading, not part of the title.
    const title = name.replace(/\(Priority:[^)]*\)|🎯\s*MVP|🎯|⚠️/gi, "").trim();
    const story = /^User Story\s+(\d+)\b/i.exec(title)?.[1];
    if (story) return { kind: "story", story: Number(story), title, line, tasks: [] };
    const kind = /^(setup|foundational|polish)\b/i.exec(title)?.[1]?.toLowerCase();
    if (kind !== "setup" && kind !== "foundational" && kind !== "polish") return undefined;
    return { kind, title, line, tasks: [] };
  }
}

function toTask(id: string, text: string, line: number, report: Report): Task {
  const task: Task = { id, line, description: text };
  for (let marker = MARKER.exec(task.description); marker; marker = MARKER.exec(task.description)) {
    const label = marker[1] ?? "";
    const story = /^US(\d+)$/.exec(label)?.[1];
    if (story) task.story = Number(story);
    else if (/^(US|Story)/i.test(label)) report(line, `task ${id} has an unknown story marker [${label}]`);
    else if (label !== "P") break;
    task.description = task.description.slice(marker[0].length);
  }
  return task;
}
