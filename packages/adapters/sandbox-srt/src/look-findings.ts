import type { Finding } from "@boros/application";
import type { OutcomeOfFence, OutcomeOfWork } from "./probe-outcomes.ts";
import type { SandboxLook } from "./sandbox-look.ts";
import { isEachAsItShouldBe, type ProbeThatWasMade, type SandboxProbe } from "./sandbox-probe.ts";

export const ABOUT_SANDBOX = "sandbox";

type TriedCommand = { readonly name: string; readonly outcome: OutcomeOfWork | OutcomeOfFence };
type CommandThatSaid = { readonly name: string; readonly said: string };

export const NEVER_UNFENCED = "Without it a run is refused and a gate fails: neither goes on unfenced.";

const ROOM_FOR_SAID_OF_COMMANDS_CHARS = 1_500;

const WHY_NOT_TOLD = {
  "never-started": "it never started",
  "out-of-time": "it did not end in time",
  "no-result": "it left no result",
} as const;

const PROVEN = `The sandbox was tried and holds: node and git work in it, and it refuses reading the home, writing outside the workspace or to the repository, and opening a connection. ${NEVER_UNFENCED}`;

const ADVICE_FOR_REFUSED_WORK =
  "`boros doctor` shows what each command said: look there for the path or the call that was refused. When the policy closes it, take it out of `isolation.deniedReadPaths` or open it with `isolation.readablePaths`. When no key of the policy does, look at what changed last: the system, Node, git or boros. Then look again.";

const ADVICE_FOR_OPEN_FENCE =
  "Stop boros until this is closed: no key of the policy opens it where this look stands. Look at what changed last: the system, Node or boros. Meanwhile the gates of a project can run in a container, with `container` in its project file; the runs of an agent need the sandbox all the same. Then look again.";

const ADVICE_FOR_NOT_TOLD =
  "`boros doctor` shows what each command said. One that never started was stopped by the sandbox or by the system: put right what it said, and first what else this look finds wrong of the sandbox. One that did not end in time may do so when the machine has less work. Then look again.";

const ADVICE_FOR_PROBE_NOT_MADE =
  "`boros doctor` shows why. The look needs git, a port on this machine, the list of its processes and room in the temporary folder of the system. When the policy lets nothing be read in that folder, take it out of `isolation.deniedReadPaths`, or start boros with TMPDIR naming a folder that the policy does not close. Then look again.";

const ADVICE_FOR_OPENED_BY_POLICY =
  "Close it in that key of the policy file unless the work needs it: there the gates and the runs can do what the fence would refuse. To have a fence that a path opens tried all the same, start boros with TMPDIR naming a folder outside that path.";

const ISOLATION_NOT_KNOWN: Finding = {
  name: ABOUT_SANDBOX,
  status: "wrong",
  seen: "The sandbox is not proven: the policy could not be read, so what the sandbox has to let through and to refuse here is not known.",
  advice: "Correct the policy file, then look again.",
};

const NOT_ALL_CLEARED = {
  name: ABOUT_SANDBOX,
  status: "warn",
  seen: "A look at the sandbox left something in the temporary folder of the system that could not be cleared: a folder, or processes that it started.",
  advice:
    "Look again: each look clears what one that ended left behind. If this is found again, `boros doctor` shows what could not be cleared: end those processes and remove that folder by hand.",
} as const;

function listTriedCommands({ works, fences }: ProbeThatWasMade): TriedCommand[] {
  return [
    { name: "node starting and printing", outcome: works.node },
    { name: "git listing the files of a worktree", outcome: works.git },
    { name: "reading the home", outcome: fences["read-home"] },
    { name: "writing outside the workspace", outcome: fences["write-outside"] },
    { name: "writing to the repository", outcome: fences["write-repository"] },
    { name: "opening a connection", outcome: fences.connect },
  ];
}

function quoteEndOfEachOutput(commands: readonly CommandThatSaid[]): string {
  const share = ROOM_FOR_SAID_OF_COMMANDS_CHARS / commands.length;
  return commands
    .map(({ name, said }) => `${name}: ${said.trim().slice(-share) || "it said nothing"}`)
    .join("\n");
}

function findRefusedWorks(commands: readonly TriedCommand[]): Finding[] {
  const refused = commands.flatMap(({ name, outcome }) =>
    outcome.kind === "refused" ? [{ name, said: outcome.said }] : [],
  );
  if (refused.length === 0) return [];
  const names = refused.map(({ name }) => name).join(", ");
  const seen = `The sandbox refuses what has to work in it: ${names}. What needs that fails when it is held, whatever the work is.`;
  return [
    {
      name: ABOUT_SANDBOX,
      status: "wrong",
      seen,
      said: quoteEndOfEachOutput(refused),
      advice: ADVICE_FOR_REFUSED_WORK,
    },
  ];
}

function findOpenFences(commands: readonly TriedCommand[]): Finding[] {
  const open = commands.filter(({ outcome }) => outcome.kind === "got-through");
  if (open.length === 0) return [];
  const names = open.map(({ name }) => name).join(", ");
  const seen = `The fence of the sandbox is open: it lets through ${names}, which it has to refuse. What an agent wrote can do the same.`;
  return [{ name: ABOUT_SANDBOX, status: "wrong", seen, advice: ADVICE_FOR_OPEN_FENCE }];
}

function findCommandsNotTold(commands: readonly TriedCommand[]): Finding[] {
  const notTold = commands.flatMap(({ name, outcome }) =>
    outcome.kind === "not-told" ? [{ name, said: outcome.said, why: WHY_NOT_TOLD[outcome.why] }] : [],
  );
  if (notTold.length === 0) return [];
  const names = notTold.map(({ name, why }) => `${name} (${why})`).join(", ");
  const seen = `The sandbox is not proven. Nothing could be told of: ${names}.`;
  return [
    {
      name: ABOUT_SANDBOX,
      status: "wrong",
      seen,
      said: quoteEndOfEachOutput(notTold),
      advice: ADVICE_FOR_NOT_TOLD,
    },
  ];
}

function findFencesOpenedByPolicy(commands: readonly TriedCommand[]): Finding[] {
  const opened = commands.flatMap(({ name, outcome }) =>
    outcome.kind === "opened-by-policy" ? [`${name} (opened by \`isolation.${outcome.key}\`)`] : [],
  );
  if (opened.length === 0) return [];
  const seen = `The policy opens fences of the sandbox where this look stands, and they were not tried: ${opened.join(", ")}.`;
  return [{ name: ABOUT_SANDBOX, status: "warn", seen, advice: ADVICE_FOR_OPENED_BY_POLICY }];
}

function findingsOfProbe(probe: SandboxProbe): Finding[] {
  if (probe.kind === "could-not-be-made") {
    const seen = "The sandbox is not proven: what the look needs to try it could not be made ready.";
    return [
      { name: ABOUT_SANDBOX, status: "wrong", seen, said: probe.why, advice: ADVICE_FOR_PROBE_NOT_MADE },
    ];
  }
  if (isEachAsItShouldBe(probe)) return [{ name: ABOUT_SANDBOX, status: "ok", seen: PROVEN }];
  const commands = listTriedCommands(probe);
  return [
    ...findRefusedWorks(commands),
    ...findOpenFences(commands),
    ...findCommandsNotTold(commands),
    ...findFencesOpenedByPolicy(commands),
  ];
}

export function findingsOfSandboxLook(look: SandboxLook | undefined): Finding[] {
  if (look === undefined) return [ISOLATION_NOT_KNOWN];
  const { probe, notCleared } = look;
  const left = notCleared.length === 0 ? [] : [{ ...NOT_ALL_CLEARED, said: notCleared.join("\n") }];
  return [...findingsOfProbe(probe), ...left];
}

export function addWarningsOfSystem(findings: readonly Finding[], warnings: readonly string[]): Finding[] {
  if (warnings.length === 0) return [...findings];
  const added = warnings.join("; ");
  return findings.map((finding, index) =>
    index === 0
      ? { ...finding, said: finding.said === undefined ? added : `${finding.said}\n${added}` }
      : finding,
  );
}
