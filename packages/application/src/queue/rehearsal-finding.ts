import type { EndingOfGate, GateEvidence, OutcomeOfGateNotPassed } from "../gates/gate-runner.ts";
import { type Finding, MAX_SAID_CHARS } from "../installation/checkup.ts";
import type { ProjectConfig } from "../project/project.ts";
import type {
  CleaningOfRehearsal,
  EndingOfRehearsal,
  MissingForRehearsal,
  PartOfRehearsal,
  Rehearsal,
} from "./rehearsal.ts";

export const NAME_OF_REHEARSAL_FINDING = "rehearsal of the gates";

const NOTHING_TO_REHEARSE = "The project names no setup and no gate, so there is nothing to rehearse.";

const EVERYTHING_PASSED = "The setup and the gates of the project passed on its trunk.";

const WHAT_WAS_MISSING: Record<MissingForRehearsal, string> = {
  "clean start": "What an earlier rehearsal left could not be cleared, so nothing was rehearsed.",
  workspace: "No workspace of the trunk could be made, so nothing was rehearsed.",
  candidate: "The workspace of the trunk gave no candidate, so no gate was rehearsed.",
  container: "The container that the project names for its gates could not be run, so no gate was rehearsed.",
  round: "The commands of the project could not be started on its trunk.",
};

const CUT_SHORT =
  "The rehearsal was cut short before its commands ended, as when a boros that starts ends what no stream waits for. That says nothing of any gate.";
const TOLD_TO_STOP =
  "The rehearsal was told to stop before its commands ended. That says nothing of the installation.";

const NOT_BEGUN =
  "The rehearsal was told to stop before it came to this project, so nothing of the project was rehearsed.";

const LEFT_BEHIND = "What the rehearsal made could not all be taken away.";

const NAME_OF_COMMAND: Record<PartOfRehearsal, string> = { setup: "setup command", gates: "gate" };

const SPEAKS_OF_THE_INSTALLATION =
  "The trunk passed its gates to become the trunk, so this speaks of the installation and not of any work.";
const ADVICE_WHEN_COMMAND_FAILED = `${SPEAKS_OF_THE_INSTALLATION} Read what the command printed, look at the programs and the environment that it needs on this machine and at what holds it, then rehearse again.`;
const ADVICE_WHEN_COMMAND_COULD_NOT_RUN = `${SPEAKS_OF_THE_INSTALLATION} No stream gets past its gates while this lasts. Look at the isolation of the policy, at what the sandbox refused and at what changed last in this installation, then rehearse again.`;
const ADVICE_WHEN_NOT_READY =
  "No stream gets past its gates while this lasts. Mend what the reason names, then rehearse again.";
const ADVICE_WHEN_IT_DID_NOT_END = "Ask for the rehearsal again.";
const ADVICE_WHEN_LEFT_BEHIND =
  "The next rehearsal starts by clearing what this one left: ask for it again once what held it is gone.";

type Paragraph = { readonly heading: string; readonly text: string };

type Told = {
  readonly status: "ok" | "warn" | "wrong";
  readonly seen: string;
  readonly advice: readonly string[];
  readonly said: readonly Paragraph[];
};

function describeEndingOfCommand(ending: EndingOfGate): string {
  switch (ending.kind) {
    case "exited":
      return `it ended with exit code ${ending.exitCode}`;
    case "timed_out":
      return "it was ended at its time limit, with no exit code";
    case "signalled":
      return ending.exitCode === null
        ? "a signal ended it, with no exit code"
        : `a signal ended it, with exit code ${ending.exitCode}`;
    case "never_started":
      return "it never started, so it has no exit code";
  }
}

function tellCommandThatDidNotPass(part: PartOfRehearsal, evidence: GateEvidence): Told {
  const { kind, gate, ending, firstLines, refusals = [] } = evidence;
  const didRun = kind === "failed";
  const how = didRun ? "ran on the trunk and failed" : "could not run on the trunk";
  return {
    status: "wrong",
    seen: `The ${NAME_OF_COMMAND[part]} "${gate}" ${how}: ${describeEndingOfCommand(ending)}.`,
    advice: [didRun ? ADVICE_WHEN_COMMAND_FAILED : ADVICE_WHEN_COMMAND_COULD_NOT_RUN],
    said: [
      { heading: "Why it never started:", text: ending.kind === "never_started" ? ending.why : "" },
      { heading: "The first lines that it printed:", text: firstLines },
      { heading: "Lines of its output that name a refusal:", text: refusals.join("\n") },
    ],
  };
}

function tellCommandWithNoEvidence(
  part: PartOfRehearsal,
  { kind, gate, detail }: OutcomeOfGateNotPassed,
  why: string,
): Told {
  return {
    status: "wrong",
    seen: `The ${NAME_OF_COMMAND[part]} "${gate}" did not pass on the trunk, and whether it could run is not known: its evidence could not be read.`,
    advice: [ADVICE_WHEN_COMMAND_FAILED],
    said: [
      {
        heading:
          kind === "could_not_run"
            ? "How it ended, and the start of what it printed:"
            : "The end of what it printed:",
        text: detail,
      },
      { heading: "Why there is no evidence:", text: why },
    ],
  };
}

function tellEndingOfRehearsal(ending: EndingOfRehearsal): Told {
  switch (ending.kind) {
    case "passed":
      return { status: "ok", seen: EVERYTHING_PASSED, advice: [], said: [] };
    case "command_did_not_pass":
      return tellCommandThatDidNotPass(ending.part, ending.evidence);
    case "command_left_no_evidence":
      return tellCommandWithNoEvidence(ending.part, ending.outcome, ending.why);
    case "not_made_ready":
      return {
        status: "wrong",
        seen: WHAT_WAS_MISSING[ending.missing],
        advice: [ADVICE_WHEN_NOT_READY],
        said: [{ heading: "The reason:", text: ending.why }],
      };
    case "cut_short":
      return {
        status: "warn",
        seen: CUT_SHORT,
        advice: [ADVICE_WHEN_IT_DID_NOT_END],
        said: [{ heading: "The reason:", text: ending.why }],
      };
    case "stopped":
      return { status: "warn", seen: TOLD_TO_STOP, advice: [ADVICE_WHEN_IT_DID_NOT_END], said: [] };
  }
}

function addWhatWasLeftBehind(told: Told, cleaning: CleaningOfRehearsal): Told {
  if (cleaning.kind === "nothing_left") return told;
  return {
    status: told.status === "ok" ? "warn" : told.status,
    seen: `${told.seen} ${LEFT_BEHIND}`,
    advice: [...told.advice, ADVICE_WHEN_LEFT_BEHIND],
    said: [...told.said, { heading: "Why something was left behind:", text: cleaning.why }],
  };
}

function fitParagraphsToFinding(paragraphs: readonly Paragraph[]): string {
  const whole = paragraphs
    .filter(({ text }) => text !== "")
    .map(({ heading, text }) => `${heading}\n${text}`);
  const fitted: string[] = [];
  let room = MAX_SAID_CHARS;
  for (const [before, paragraph] of [...whole.entries()].reverse()) {
    const share = Math.floor(room / (before + 1));
    const cut = paragraph.slice(0, share);
    fitted.unshift(cut);
    room -= cut.length + "\n".length;
  }
  return fitted.join("\n");
}

export function findingOfRehearsal(
  rehearsal: Rehearsal,
  { id: project }: Pick<ProjectConfig, "id">,
): Finding {
  const about = { name: NAME_OF_REHEARSAL_FINDING, project };
  if (rehearsal.kind === "nothing_to_rehearse")
    return { ...about, status: "absent", seen: NOTHING_TO_REHEARSE };
  if (rehearsal.kind === "not_begun")
    return { ...about, status: "warn", seen: NOT_BEGUN, advice: ADVICE_WHEN_IT_DID_NOT_END };
  const told = addWhatWasLeftBehind(tellEndingOfRehearsal(rehearsal), rehearsal.cleaning);
  const { status, seen } = told;
  if (status === "ok") return { ...about, status, seen };
  const said = fitParagraphsToFinding(told.said);
  return { ...about, status, seen, advice: told.advice.join(" "), ...(said === "" ? {} : { said }) };
}
