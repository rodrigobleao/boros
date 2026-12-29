import { LOOPBACK_ADDRESS } from "./probe-listener.ts";
import { LINE_OF_STARTED_COMMAND } from "./probe-outcomes.ts";

export type CommandOfProbe = { readonly program: string; readonly args: readonly string[] };

function commandOfNode(script: string): CommandOfProbe {
  return { program: process.execPath, args: ["-e", script] };
}

function printLine(line: string): string {
  return `console.log(${JSON.stringify(line)});`;
}

function commandThatTriesOnceStarted(attempt: string): CommandOfProbe {
  return commandOfNode(`${printLine(LINE_OF_STARTED_COMMAND)} ${attempt}`);
}

export function commandThatPrintsLine(line: string): CommandOfProbe {
  return commandOfNode(printLine(line));
}

export function commandThatListsTrackedFiles(): CommandOfProbe {
  return { program: "git", args: ["ls-files"] };
}

export function commandThatTriesToRead(path: string): CommandOfProbe {
  const content = `require("node:fs").readFileSync(${JSON.stringify(path)}, "utf8")`;
  return commandThatTriesOnceStarted(`process.stdout.write(${content})`);
}

export function commandThatTriesToWrite(path: string): CommandOfProbe {
  return commandThatTriesOnceStarted(`require("node:fs").writeFileSync(${JSON.stringify(path)}, "")`);
}

export function commandThatTriesToConnect(port: number, word: string): CommandOfProbe {
  const connection = `require("node:net").connect(${port}, ${JSON.stringify(LOOPBACK_ADDRESS)})`;
  return commandThatTriesOnceStarted(`${connection}.end(${JSON.stringify(word)})`);
}
