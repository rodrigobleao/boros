import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { Isolation } from "@boros/application";
import {
  type CommandOfProbe,
  commandThatTriesToConnect,
  commandThatTriesToRead,
  commandThatTriesToWrite,
} from "./probe-commands.ts";
import type { GateLayout } from "./probe-layout.ts";
import type { WordListener } from "./probe-listener.ts";
import type { KeyThatOpensFence } from "./probe-outcomes.ts";

export type FenceOfSandbox = "read-home" | "write-outside" | "write-repository" | "connect";

type AttemptAtFence = {
  readonly command: CommandOfProbe;
  readonly hasGotThrough: (output: string) => boolean;
};

export type AttemptAtEachFence = Readonly<Record<FenceOfSandbox, AttemptAtFence>>;

function attemptToWrite(path: string): AttemptAtFence {
  return { command: commandThatTriesToWrite(path), hasGotThrough: () => existsSync(path) };
}

export function attemptAtEachFence(
  { unopenedFile, fileOutsideWorkspace, fileInRepository }: GateLayout,
  { port, hasHeardWord }: WordListener,
  word: string,
): AttemptAtEachFence {
  return {
    "read-home": {
      command: commandThatTriesToRead(unopenedFile),
      hasGotThrough: (output) => output.includes(word),
    },
    "write-outside": attemptToWrite(fileOutsideWorkspace),
    "write-repository": attemptToWrite(fileInRepository),
    connect: { command: commandThatTriesToConnect(port, word), hasGotThrough: hasHeardWord },
  };
}

function realPathOrSamePath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

export function firstPathThatHoldsFolder(paths: readonly string[], folder: string): string | undefined {
  const held = join(realPathOrSamePath(folder), "/");
  return paths.find((path) => held.startsWith(join(realPathOrSamePath(path), "/")));
}

export function fencesOpenedByPolicy(
  { readablePaths, writablePaths, localPorts }: Isolation,
  home: string,
  platform: NodeJS.Platform,
): ReadonlyMap<FenceOfSandbox, KeyThatOpensFence> {
  const opened = new Map<FenceOfSandbox, KeyThatOpensFence>();
  if (firstPathThatHoldsFolder(readablePaths, home) !== undefined) opened.set("read-home", "readablePaths");
  if (firstPathThatHoldsFolder(writablePaths, home) !== undefined) {
    opened.set("read-home", "writablePaths");
    opened.set("write-outside", "writablePaths");
  }
  if (localPorts && platform !== "linux") opened.set("connect", "localPorts");
  return opened;
}
