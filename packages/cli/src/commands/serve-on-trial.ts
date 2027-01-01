import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { saidBy } from "@boros/application";
import { EXIT_FAILED } from "../constants.ts";
import { addressOf, urlAt } from "../service/serve.ts";
import { looksFromCheapest } from "../updates/looks-at-version.ts";
import { commandLineOfVersionIn } from "../updates/runtime-folders.ts";
import { RUNTIME_OF_THIS_BOROS } from "../updates/self-updates.ts";
import { startServedVersion } from "../updates/served-version.ts";
import { serveUnderJudgement } from "../updates/trial-judgement.ts";
import { goBackFromTrial } from "../updates/way-back-from-trial.ts";
import { type OutputsOfCommandLine, readInvocation } from "./command-line.ts";
import { CLOCK, openStoreIn } from "./compose.ts";
import { refuseWithSentence } from "./given.ts";

const SIGNALS_TO_END = ["SIGTERM", "SIGINT"] as const;

const OUTPUTS_OF_THIS_PROCESS: OutputsOfCommandLine = {
  writeOutput: (text) => process.stdout.write(text),
  writeErrorOutput: (text) => process.stderr.write(text),
};

function listenForSignalToEnd(): AbortSignal {
  const told = new AbortController();
  for (const signal of SIGNALS_TO_END) process.on(signal, () => told.abort());
  return told.signal;
}

export async function waitUnlessStopped(ms: number, stop: AbortSignal): Promise<void> {
  await sleep(ms, undefined, { signal: stop });
}

function serveFolderUnderJudgement(folder: string, flags: readonly string[]): Promise<number> {
  const given = readInvocation(flags);
  const { dataDir, listen } = given;
  const { host, port } = addressOf(listen);
  const runtime = { ...RUNTIME_OF_THIS_BOROS, folder };
  const serveArgs = [...process.execArgv, commandLineOfVersionIn(folder), "serve", ...flags];
  const openStore = () => openStoreIn(dataDir);
  return serveUnderJudgement({
    dataDir,
    folder,
    clock: CLOCK,
    toldToEnd: listenForSignalToEnd(),
    looksFromCheapest: looksFromCheapest({
      dataDir,
      runtime,
      flags,
      healthUrl: `${urlAt(host, port)}/healthz`,
    }),
    wait: waitUnlessStopped,
    startServe: () => startServedVersion({ program: runtime.node, args: serveArgs }, OUTPUTS_OF_THIS_PROCESS),
    goBack: (trial, why, endVersionServed) =>
      goBackFromTrial({ clock: CLOCK, given, runtime, openStore }, trial, why, endVersionServed),
    say: (line) => OUTPUTS_OF_THIS_PROCESS.writeErrorOutput(`${line}\n`),
  });
}

export async function serveVersionOnTrial(words: readonly string[]): Promise<number> {
  const [folder, ...flags] = words;
  if (folder === undefined || folder.startsWith("-")) {
    return refuseWithSentence("name the folder of the version to serve, and then the flags of serve");
  }
  try {
    return await serveFolderUnderJudgement(resolve(folder), flags);
  } catch (failure) {
    OUTPUTS_OF_THIS_PROCESS.writeErrorOutput(`boros: ${saidBy(failure)}\n`);
    return EXIT_FAILED;
  }
}
