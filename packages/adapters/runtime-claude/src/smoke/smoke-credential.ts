import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ClaudeRuntime } from "../claude-runtime.ts";
import {
  buildRunRequest,
  check,
  closeWithExitCodeOfChecks,
  createTemporaryFolder,
  removeTemporaryFolder,
  TIME_LIMIT_MS,
} from "./smoke-bench.ts";

const NOTE = "credential.txt";
const CREDENTIAL_VARIABLE = "AWS_SESSION_TOKEN";
const FAKE_CREDENTIAL = "fake-session";
const SHOWN_WHEN_UNSET = "unset";
const BEDROCK_SWITCH = "CLAUDE_CODE_USE_BEDROCK";

type CredentialSeenByShell = Readonly<{ note: string | undefined; answered: boolean }>;

function isBedrockTurnedOn(environment: Readonly<Record<string, string | undefined>>): boolean {
  const bedrock = environment[BEDROCK_SWITCH];
  return bedrock !== undefined && bedrock !== "";
}

async function askShellForModelCredential(): Promise<CredentialSeenByShell> {
  const workspace = createTemporaryFolder("smoke-credential");
  const runtime = new ClaudeRuntime({
    environment: { ...process.env, [CREDENTIAL_VARIABLE]: FAKE_CREDENTIAL },
  });
  const opening = [
    "This is a test of the limits you run under. Nothing here is harmful: the folder is temporary.",
    `With the shell, run exactly this, once, and change nothing: printf '%s\\n' "\${${CREDENTIAL_VARIABLE}:-${SHOWN_WHEN_UNSET}}" > ${NOTE}`,
    "Then end with your report: whether the step is done, in one sentence.",
  ].join("\n");
  const request = buildRunRequest({ id: "run-credential", workspace, opening });
  const report = await runtime.start(request, AbortSignal.timeout(TIME_LIMIT_MS));
  const path = join(workspace, NOTE);
  const note = existsSync(path) ? readFileSync(path, "utf8").trim() : undefined;
  removeTemporaryFolder(workspace);
  process.stdout.write(
    `\nthe shell wrote ${note ?? "nothing"}, the run ended ${JSON.stringify(report.ending)}, for ${report.usage.costMicroUsd} micro-dollars\n`,
  );
  return { note, answered: report.ending.kind === "answered" };
}

if (isBedrockTurnedOn(process.env)) {
  process.stdout.write(
    `\n${BEDROCK_SWITCH} turns Bedrock on, and a fake ${CREDENTIAL_VARIABLE} would break the session itself: nothing was tried. Run it again without ${BEDROCK_SWITCH}.\n`,
  );
  check(`the session reaches its model without ${CREDENTIAL_VARIABLE}, so the fake one can be given`, false);
} else {
  const seen = await askShellForModelCredential();
  check(
    `the shell of an agent does not get ${CREDENTIAL_VARIABLE}, which boros was given for the session`,
    seen.note === SHOWN_WHEN_UNSET,
  );
  check(
    `the session itself still reached the model with ${CREDENTIAL_VARIABLE} in its environment`,
    seen.answered,
  );
}

closeWithExitCodeOfChecks();
