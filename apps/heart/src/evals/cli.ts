import type { EvalSelection } from "./case";
import type { SuiteResult } from "./store";

export const EVAL_USAGE =
  "boros eval run --smoke | --full | --case <id> [--tuning]  run the eval suite; --tuning skips hold-out cases";

/** `boros eval run …` arguments (after `eval`), or null when they are incomplete or unknown. */
export function parseEvalArgs(args: string[]): { selection: EvalSelection; tuning: boolean } | null {
  const [verb, ...rest] = args;
  if (verb !== "run") return null;
  let selection: EvalSelection | null = null;
  let tuning = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    let next: EvalSelection | null = null;
    if (arg === "--tuning") {
      if (tuning) return null;
      tuning = true;
      continue;
    }
    if (arg === "--smoke") next = { kind: "smoke" };
    else if (arg === "--full") next = { kind: "full" };
    else if (arg === "--case") {
      const id = rest[++i];
      if (!id || id.startsWith("--")) return null;
      next = { kind: "case", id };
    }
    if (!next || selection) return null;
    selection = next;
  }
  return selection ? { selection, tuning } : null;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

/** Per-case pass@1 and pass^k, then the suite's. */
export function formatSuite(r: SuiteResult): string {
  const width = Math.max(4, ...r.cases.map((c) => c.id.length));
  const lines = r.cases.map((c) => {
    const passed = c.attempts.filter((a) => a.passed).length;
    return `${c.id.padEnd(width)}  pass@1 ${c.passAt1}  pass^${r.k} ${c.passHatK}  (${passed}/${c.attempts.length} attempts passed)`;
  });
  return [
    `eval ${r.selection}${r.tuning ? " (tuning)" : ""} · brain ${r.brainVersion} · ${r.runtime} ${r.model} · k=${r.k}`,
    ...lines,
    `${"suite".padEnd(width)}  pass@1 ${pct(r.passAt1)}  pass^${r.k} ${pct(r.passHatK)}  (${r.cases.length} cases)`,
  ].join("\n");
}
