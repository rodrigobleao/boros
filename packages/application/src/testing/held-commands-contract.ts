import { describe, expect, it } from "vitest";
import type { Awaitable } from "../ports.ts";

export const FOLDERS_COMMANDS_MAY_WRITE = [
  "a folder of the policy",
  "a folder of the policy named through a link of the system",
  "a folder of the policy that is not there yet",
  "the workspace",
  "the temporary folder of the job",
] as const;
export type FolderCommandsMayWrite = (typeof FOLDERS_COMMANDS_MAY_WRITE)[number];

export type LeftByFirstCommand = "as it was" | "a link to another folder";

export type AnswerToHeldCommand =
  { readonly kind: "held"; readonly given: unknown } | { readonly kind: "refused"; readonly said: string };

export type TwoHeldCommands = {
  readonly folder: string;
  readonly first: AnswerToHeldCommand;
  readonly next: AnswerToHeldCommand;
};

export type HolderOfCommandsUnderTest = {
  holdTwoCommands(folder: FolderCommandsMayWrite, left: LeftByFirstCommand): Awaitable<TwoHeldCommands>;
};

export function describeHolderOfCommands(
  name: string,
  make: () => Awaitable<HolderOfCommandsUnderTest>,
): void {
  describe(`${name}, as what holds two commands in a row`, () => {
    it.each(FOLDERS_COMMANDS_MAY_WRITE)(
      "gives the next command exactly what it gave the first, when that left %s as it was",
      async (folder) => {
        const { first, next } = await (await make()).holdTwoCommands(folder, "as it was");
        expect(first).toMatchObject({ kind: "held" });
        expect(next).toEqual(first);
      },
    );

    it.each(FOLDERS_COMMANDS_MAY_WRITE)(
      "refuses the next command by the name of the folder, or gives it exactly what it gave the first, when that tried to leave a link in the place of %s",
      async (changed) => {
        const { folder, first, next } = await (await make()).holdTwoCommands(
          changed,
          "a link to another folder",
        );
        expect(first).toMatchObject({ kind: "held" });
        if (next.kind === "held") expect(next).toEqual(first);
        else expect(next.said.startsWith(`${folder}: `), next.said).toBe(true);
      },
    );
  });
}
