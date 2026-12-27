import { quotasOf, reportOn, streamOf, summaryOver } from "@boros/application";
import { backup, rehearse, restore } from "./backup.ts";
import { carryOutCommandLine } from "./command-line.ts";
import { overview, status, submit, tell, work } from "./commands.ts";
import { CLOCK, compose, withPartsOfServing } from "./compose.ts";
import { doctor } from "./doctor.ts";
import { makeDataFolder } from "./folders.ts";
import { chooseTrunkFollowedWhileServing } from "./followed-project.ts";
import { initiate } from "./init.ts";
import { sayKeptCommit } from "./orders.ts";
import { putRuntimeBack } from "./put-back.ts";
import { addToken, loadAccess, serve } from "./serve.ts";
import { service, thisMachine } from "./service.ts";
import { loadSettings } from "./settings.ts";
import { stopAll, waitForSignalToStop } from "./stop.ts";

const WORDS_BEFORE_COMMAND_LINE = 2;

process.exitCode = await carryOutCommandLine(
  process.argv.slice(WORDS_BEFORE_COMMAND_LINE),
  {
    writeOutput: (text) => process.stdout.write(text),
    writeErrorOutput: (text) => process.stderr.write(text),
  },
  {
    addToken,
    backup,
    chooseTrunkFollowedWhileServing,
    clock: CLOCK,
    compose,
    doctor,
    initiate,
    loadAccess,
    loadSettings,
    makeDataFolder,
    overview,
    putRuntimeBack,
    quotasOf,
    rehearse,
    reportOn,
    restore,
    sayKeptCommit,
    serve,
    service,
    status,
    stopAll,
    streamOf,
    submit,
    summaryOver,
    tell,
    thisMachine,
    waitForSignalToStop,
    withPartsOfServing,
    work,
  },
);
