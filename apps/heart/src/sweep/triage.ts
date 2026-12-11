import type { Card, Project, Settings } from "@boros/shared";
import picomatch from "picomatch";
import type { JudgeAsk } from "../judge/judge";
import type { BugBlocks, Finding, FindingKind, JudgeAnswer } from "../sessions/protocol";

/** Where a finding goes: a FIX card of its own, or the project's sweep ledger. */
export type TriageRoute = "card" | "sweep";

/** A finding's triage: where it goes, who decided (a rule or the judge) and why. */
export interface Triage {
  route: TriageRoute;
  decidedBy: "rule" | "judge";
  reason: string;
  /** The finding's kind as triaged: the fang's own, `docs` for a documentation file, or `unknown`. */
  kind: FindingKind | "unknown";
}

/** The judge as triage uses it. */
export interface TriageJudge {
  judge(ask: JudgeAsk): Promise<JudgeAnswer[]>;
}

export interface TriageContext {
  project: Project;
  /** The card whose fang (or reviewer) found the problems. */
  card: Card;
  /** What a bug reported mid-run stops: anything but `none` makes every finding a card. */
  blocks: BugBlocks;
  settings: Settings["sweep"];
  /** Open items in the project's ledger before these findings. */
  openItems: number;
  /** Absent (or `settings.judge` off): a finding no rule settles becomes a card. */
  judge?: TriageJudge;
  /** How long triage waits for the judge before filing the unsettled findings as cards. */
  judgeTimeoutMs?: number;
}

/** The judge never holds up the card that found the problems for long: past this, the findings become cards. */
export const JUDGE_TIMEOUT_MS = 10 * 60_000;

const SWEEP = "sweep";
const CARD = "card";

/**
 * The rules that settle a finding without the judge, in order: a blocker or a bug is a card; with the ledger off or
 * full, or a detail too long to be small, a card; a finding the fang calls docs or cleanup, or one in a documentation
 * file, is swept. Null: no rule settles it.
 */
export function triageRule(
  finding: Finding,
  blocks: BugBlocks,
  settings: Settings["sweep"],
  openItems: number,
): Triage | null {
  const kind = finding.kind ?? (isDoc(finding.path, settings) ? "docs" : "unknown");
  const card = (reason: string): Triage => ({ route: "card", decidedBy: "rule", reason, kind });
  if (blocks !== "none") return card(`it blocks ${blocks === "everything" ? "every card" : "its card"}`);
  if (finding.kind === "bug") return card("the fang reported it as a bug");
  if (!settings.enabled) return card("the sweep ledger is off");
  if (openItems >= settings.maxOpenItems)
    return card(
      `the sweep ledger is full (${openItems} open items, sweep.maxOpenItems ${settings.maxOpenItems})`,
    );
  if (finding.detail.length > settings.maxDetailChars)
    return card(
      `its detail is longer than sweep.maxDetailChars (${settings.maxDetailChars}): not a small finding`,
    );
  const sweep = (reason: string): Triage => ({ route: "sweep", decidedBy: "rule", reason, kind });
  if (finding.kind === "docs") return sweep("the fang reported documentation drift");
  if (finding.kind === "cleanup") return sweep("the fang reported a cleanup");
  if (kind === "docs") return sweep(`${finding.path} is documentation (sweep.docPatterns)`);
  return null;
}

function isDoc(path: string, settings: Settings["sweep"]): boolean {
  return settings.docPatterns.some((p) => picomatch(p, { dot: true })(path));
}

function question(id: string, f: Finding): JudgeAsk["questions"][number] {
  return {
    id,
    kind: "finding-triage",
    text: [
      "The card's fang found this problem outside its write scope. Is it a real bug (wrong behaviour, a failing or",
      "flaky test, a broken build, a security or data problem) that needs a FIX card of its own, or a small finding",
      "(documentation drift, dead code, a lint warning, naming) that belongs in the project's sweep ledger, fixed",
      "later with others? Choose `card` or `sweep`, and give your reason as the rationale.",
      "",
      `Finding: ${f.title}`,
      `File: ${f.path}`,
      `Detail: ${f.detail}`,
    ].join("\n"),
    options: [CARD, SWEEP],
    recommended: CARD,
  };
}

/** The judge's verdict on one finding as a triage: only a clear `sweep` decision sweeps it. */
function fromJudge(answer: JudgeAnswer | undefined): Triage {
  const kind = "unknown";
  if (!answer) return { route: "card", decidedBy: "judge", reason: "the judge gave no verdict", kind };
  if (answer.verdict === "decide") {
    const route: TriageRoute = answer.choice.trim().toLowerCase() === SWEEP ? "sweep" : "card";
    return { route, decidedBy: "judge", reason: answer.rationale, kind };
  }
  return {
    route: "card",
    decidedBy: "judge",
    reason: `the judge did not decide (${answer.verdict}${answer.why ? `: ${answer.why}` : ""})`,
    kind,
  };
}

function timeout(ms: number): Promise<null> {
  return new Promise((resolve) => setTimeout(() => resolve(null), ms).unref());
}

/**
 * Triage a batch of findings (HEART-108): the rules first, then one judge session for the findings no rule settles,
 * whose reasons are recorded. Never throws: a judge that fails or takes too long leaves its findings as cards, so a
 * real bug is never lost.
 */
export async function triageFindings(findings: Finding[], ctx: TriageContext): Promise<Triage[]> {
  let open = ctx.openItems;
  const ruled = findings.map((finding, i) => {
    const triage = triageRule(finding, ctx.blocks, ctx.settings, open);
    if (triage?.route === "sweep") open += 1;
    return { id: `finding-${i + 1}`, finding, triage };
  });
  const unsettled = ruled.filter((r) => r.triage === null);
  const judged = new Map<string, Triage>();
  if (unsettled.length > 0) {
    const answers =
      ctx.judge && ctx.settings.judge
        ? await Promise.race([
            ctx.judge
              .judge({
                project: ctx.project,
                card: ctx.card,
                risk: ctx.card.risk,
                questions: unsettled.map((r) => question(r.id, r.finding)),
              })
              .catch(() => null),
            timeout(ctx.judgeTimeoutMs ?? JUDGE_TIMEOUT_MS),
          ])
        : null;
    for (const r of unsettled) {
      const triage = answers
        ? fromJudge(answers.find((a) => a.id === r.id))
        : unjudged(
            !ctx.settings.judge
              ? "sweep.judge is off"
              : ctx.judge
                ? "the judge failed or took too long"
                : "no judge is available",
          );
      if (triage.route === "sweep" && open >= ctx.settings.maxOpenItems)
        judged.set(r.id, {
          ...triage,
          route: "card",
          reason: `${triage.reason} (but the sweep ledger is full)`,
        });
      else {
        if (triage.route === "sweep") open += 1;
        judged.set(r.id, triage);
      }
    }
  }
  return ruled.map((r) => r.triage ?? judged.get(r.id) ?? unjudged("the judge gave no verdict"));
}

/** A finding no rule settles and the judge did not see: a card, so a real bug is never lost. */
function unjudged(why: string): Triage {
  return { route: "card", decidedBy: "rule", reason: `no rule settles it and ${why}`, kind: "unknown" };
}
