import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import {
  type AnswerToHeldCommand,
  describeHolderOfCommands,
  type HolderOfCommandsUnderTest,
} from "@boros/application/testing";
import { type HeldCommand, PathLeadsElsewhere } from "@boros/jobs";
import { afterAll, describe, expect, it } from "vitest";
import { sandboxFor } from "../sandbox.ts";
import { folderToChange, isolationThatOpens, makeFoldersToHold } from "../testing/folders-to-hold.ts";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function answerOnceReady(held: HeldCommand, job: string): AnswerToHeldCommand {
  try {
    held.makeFolderReady?.();
  } catch (failure) {
    if (failure instanceof PathLeadsElsewhere) return { kind: "refused", said: failure.message };
    throw failure;
  }
  const settings: unknown = JSON.parse(readFileSync(join(job, "sandbox.json"), "utf8"));
  return { kind: "held", given: { program: held.program, args: held.args, settings } };
}

function holderBySettings(): HolderOfCommandsUnderTest {
  const folders = makeFoldersToHold();
  roots.push(folders.root);
  const { home, workspace, repository, job, elsewhere } = folders;
  return {
    holdTwoCommands: (changed, left) => {
      const folder = folderToChange(changed, folders);
      const wrap = sandboxFor(isolationThatOpens(changed, folder), home)({ repository });
      const spec = { program: "/usr/bin/true", args: [], cwd: workspace, env: {}, timeoutMs: 1_000 };
      const first = answerOnceReady(wrap(spec, job), job);
      const itself = existsSync(folder) ? realpathSync(folder) : folder;
      if (left === "as it was") mkdirSync(itself, { recursive: true });
      else {
        rmSync(itself, { recursive: true, force: true });
        symlinkSync(elsewhere, itself);
      }
      return { folder, first, next: answerOnceReady(wrap(spec, job), job) };
    },
  };
}

describeHolderOfCommands("the sandbox, by the settings that it writes", holderBySettings);

describe("the sandbox, by the settings that it writes", () => {
  it.each([
    "a folder of the policy",
    "a folder of the policy named through a link of the system",
    "a folder of the policy that is not there yet",
    "the workspace",
    "the temporary folder of the job",
  ] as const)("starts no command once %s is a link to another folder", async (changed) => {
    const { next } = await holderBySettings().holdTwoCommands(changed, "a link to another folder");
    expect(next.kind).toBe("refused");
  });
});
