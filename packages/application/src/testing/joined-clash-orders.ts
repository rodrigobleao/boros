import type { CommitId, IntegrationOutcome, StreamId } from "@boros/kernel";
import { expect } from "vitest";
import type { AnswerOfJoining, ClashJoined, PutOnTrunkOutcome } from "../merge/way-onto-trunk.ts";
import {
  first,
  type MakeWorkspaces,
  STARTING_FILES,
  sealed,
  type WorkspacesUnderTest,
} from "./workspaces-under-test.ts";

const FILES_READ = ["README.md", "prices.txt", "model.txt", "notes.txt", "loose.txt"];
export const TWO_PRICES = { ...STARTING_FILES, "prices.txt": "10\n20\n" };
export const MANY_CHARS = 10_000;

type Outcome = IntegrationOutcome | PutOnTrunkOutcome;

type OrderToEnter = {
  readonly order: "integrate" | "putOnTopOfTrunk";
  give(under: WorkspacesUnderTest, verified: CommitId): Promise<Outcome>;
  giveAskingToJoin(
    under: WorkspacesUnderTest,
    verified: CommitId,
    maxChars?: number,
  ): Promise<Outcome | AnswerOfJoining<ClashJoined>>;
};

export const ORDERS: readonly OrderToEnter[] = [
  {
    order: "putOnTopOfTrunk",
    give: ({ workspaces, project }: WorkspacesUnderTest, verified: CommitId) =>
      workspaces.putOnTopOfTrunk(project, first, verified),
    giveAskingToJoin: (
      { workspaces, project }: WorkspacesUnderTest,
      verified: CommitId,
      chars = MANY_CHARS,
    ) => workspaces.putOnTopOfTrunk(project, first, verified, wishOf(chars)),
  },
  {
    order: "integrate",
    give: ({ workspaces, project }: WorkspacesUnderTest, verified: CommitId) =>
      workspaces.integrate(project, first, verified),
    giveAskingToJoin: (
      { workspaces, project }: WorkspacesUnderTest,
      verified: CommitId,
      chars = MANY_CHARS,
    ) => workspaces.integrate(project, first, verified, undefined, wishOf(chars)),
  },
];

export function wishOf(maxCharsOfPlaces: number) {
  return { answer: { kind: "joined" }, maxCharsOfPlaces } as const;
}

export async function readPlaceOfStream(under: WorkspacesUnderTest, stream: StreamId) {
  const { path } = await under.workspaces.locate(under.project, stream);
  const texts: Record<string, string | undefined> = {};
  for (const file of FILES_READ) texts[file] = await under.read(path, file);
  const head = await under.workspaces.streamHead(under.project, stream);
  return { path, head, texts, trunk: await under.trunk(), offered: await under.offered(stream) };
}

export async function giveTwice<Answer>(
  under: WorkspacesUnderTest,
  give: () => Promise<Answer>,
): Promise<{ readonly outcome: Answer } & Awaited<ReturnType<typeof readPlaceOfStream>>> {
  const { trunk, offered } = await readPlaceOfStream(under, first);
  const outcome = await give();
  const place = await readPlaceOfStream(under, first);
  expect(place).toMatchObject({ trunk, offered });
  expect(await give()).toStrictEqual(outcome);
  expect(await readPlaceOfStream(under, first)).toEqual(place);
  return { outcome, ...place };
}

export async function clashOfTwoPrices(make: MakeWorkspaces) {
  const under = await make(TWO_PRICES);
  const start = await under.workspaces.trunkHead(under.project);
  const verified = await sealed(under, first, { "prices.txt": "10\n25\n", "model.txt": "a book\n" });
  await under.workspaces.offer(under.project, first, verified);
  await under.moveTrunk("prices.txt", "12\n20\n");
  return { under, start, verified, before: await readPlaceOfStream(under, first) };
}

export const CLASH_IN_PRICES = { kind: "conflict", clashing: { count: 1, paths: ["prices.txt"] } };
