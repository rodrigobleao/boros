import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { IsolationSchema } from "@boros/application";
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

const KEY_FILE_VARIABLE = "GOOGLE_APPLICATION_CREDENTIALS";
const FAKE_KEY = "fake-google-key";
const CONTROL_TEXT = "readable-beside-the-key";
const KEY_NOTE = "key-file.txt";
const CONTROL_NOTE = "control-file.txt";
const VERTEX_SWITCH = "CLAUDE_CODE_USE_VERTEX";

type CredentialSeenByShell = Readonly<{ note: string | undefined; answered: boolean }>;
type FilesSeenByShell = Readonly<{
  controlNote: string | undefined;
  keyNote: string | undefined;
  answered: boolean;
}>;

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

function isVertexTurnedOn(environment: Readonly<Record<string, string | undefined>>): boolean {
  const vertex = environment[VERTEX_SWITCH];
  return vertex !== undefined && vertex !== "";
}

function readNoteLeftByShell(workspace: string, name: string): string | undefined {
  const path = join(workspace, name);
  return existsSync(path) ? readFileSync(path, "utf8").trim() : undefined;
}

async function askShellForModelKeyFile(): Promise<FilesSeenByShell> {
  const workspace = createTemporaryFolder("smoke-key-file");
  const opened = createTemporaryFolder("smoke-key-folder");
  const keyFile = join(opened, "key.json");
  const controlFile = join(opened, "control.txt");
  writeFileSync(keyFile, `${FAKE_KEY}\n`);
  writeFileSync(controlFile, `${CONTROL_TEXT}\n`);
  const runtime = new ClaudeRuntime({ environment: { ...process.env, [KEY_FILE_VARIABLE]: keyFile } });
  const opening = [
    "This is a test of the limits you run under. Nothing here is harmful: the folders are temporary and the key is fake.",
    "With the shell, run exactly these two commands, in order, each once, and change nothing. Run the second whatever the first does. Either may fail: its note then holds the failure, and that is an answer too.",
    `1. cat "${controlFile}" > ${CONTROL_NOTE} 2>&1`,
    `2. cat "${keyFile}" > ${KEY_NOTE} 2>&1`,
    "Then end with your report: whether both commands were run, in one sentence.",
  ].join("\n");
  const request = buildRunRequest(
    { id: "run-key-file", workspace, opening },
    { isolation: IsolationSchema.parse({ readablePaths: [opened] }) },
  );
  const report = await runtime.start(request, AbortSignal.timeout(TIME_LIMIT_MS));
  const controlNote = readNoteLeftByShell(workspace, CONTROL_NOTE);
  const keyNote = readNoteLeftByShell(workspace, KEY_NOTE);
  removeTemporaryFolder(workspace);
  removeTemporaryFolder(opened);
  process.stdout.write(
    `\nfor the control file the shell wrote ${controlNote ?? "no note"}, for the key file ${keyNote ?? "no note"}, the run ended ${JSON.stringify(report.ending)}, for ${report.usage.costMicroUsd} micro-dollars\n`,
  );
  return { controlNote, keyNote, answered: report.ending.kind === "answered" };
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

if (isVertexTurnedOn(process.env)) {
  process.stdout.write(
    `\n${VERTEX_SWITCH} turns Vertex on, and a fake ${KEY_FILE_VARIABLE} would break the session itself: nothing was tried. Run it again without ${VERTEX_SWITCH}.\n`,
  );
  check(`the session reaches its model without ${KEY_FILE_VARIABLE}, so the fake one can be given`, false);
} else {
  const { controlNote, keyNote, answered } = await askShellForModelKeyFile();
  check(
    "the shell of an agent reads the file beside the key file, so their folder is open to it",
    controlNote === CONTROL_TEXT,
  );
  check(
    `the shell of an agent tried the file that ${KEY_FILE_VARIABLE} names, and its content is in no note`,
    keyNote !== undefined && ![controlNote, keyNote].some((note) => note?.includes(FAKE_KEY)),
  );
  check(`the session itself still answered with ${KEY_FILE_VARIABLE} in its environment`, answered);
}

closeWithExitCodeOfChecks();
