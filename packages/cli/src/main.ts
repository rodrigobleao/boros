import {
  giveOrderToDrain,
  giveOrderToGoOn,
  giveOrderToPause,
  quotasOf,
  reportOn,
  streamOf,
  summaryOver,
  tellWhatIssuesCameTo,
} from "@boros/application";
import { backup, rehearse, restore } from "./backups/backup.ts";
import { carryOutCommandLine } from "./commands/command-line.ts";
import { overview, submit, tell, workUntilToldToStop } from "./commands/commands.ts";
import { CLOCK, compose, listTroublesKeptIn, withPartsOfServing } from "./commands/compose.ts";
import { doctor } from "./commands/doctor.ts";
import { chooseTrunkFollowedWhileServing } from "./commands/followed-project.ts";
import { initiate } from "./commands/init.ts";
import { sayKeptCommit } from "./commands/orders.ts";
import { listLinesOfProjectStatus } from "./commands/status.ts";
import { makeDataFolder } from "./installation/folders.ts";
import { loadSettings } from "./installation/settings.ts";
import { endProcessIfToldToStop, stopAll, waitForSignalToStop } from "./installation/stop.ts";
import { addToken, loadAccess, serve } from "./service/serve.ts";
import { service, thisMachine } from "./service/service.ts";
import { commitOf } from "./updates/commit.ts";
import { putRuntimeBack } from "./updates/put-back.ts";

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
    commitOf,
    compose,
    doctor,
    giveOrderToDrain,
    giveOrderToGoOn,
    giveOrderToPause,
    initiate,
    listTroublesKeptIn,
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
    status: listLinesOfProjectStatus,
    stopAll,
    streamOf,
    submit,
    summaryOver,
    tell,
    tellWhatIssuesCameTo,
    thisMachine,
    waitForSignalToStop,
    withPartsOfServing,
    workUntilToldToStop,
  },
);

endProcessIfToldToStop();
