export type ChecksAtTheRemote = { readonly certain: readonly string[]; readonly everyStep: boolean };

const CHECKS_AT_THE_REMOTE_OF_EVERY_STEP =
  "Once your work passes every check of this machine, it is pushed for you, and the checks at the project's remote judge it there.";

const CHECKS_AT_THE_REMOTE_OF_THE_WHOLE_CHANGE =
  "Once every step of this work has passed the checks of this machine, the whole change is pushed for you, and the checks at the project's remote judge it there, all its steps together.";

const CERTAIN_CHECKS_AT_THE_REMOTE = "One refusal by any of these sends the work back:";

function tellWhichRemoteChecksToTry(whoHearsOfRefusal: "you" | "a run"): string {
  return `The project's own instructions tell which of those checks to try in this folder and which to leave to the remote: what the remote refuses comes back to ${whoHearsOfRefusal}.`;
}

export function tellChecksAtTheRemote(checks: ChecksAtTheRemote | undefined): string {
  if (!checks) return "";
  const names = checks.certain.map((name) => `\`${name}\``).join(", ");
  const certain = names === "" ? [] : [`${CERTAIN_CHECKS_AT_THE_REMOTE} ${names}.`];
  return checks.everyStep
    ? [CHECKS_AT_THE_REMOTE_OF_EVERY_STEP, ...certain, tellWhichRemoteChecksToTry("you")].join("\n")
    : [CHECKS_AT_THE_REMOTE_OF_THE_WHOLE_CHANGE, ...certain, tellWhichRemoteChecksToTry("a run")].join("\n");
}
