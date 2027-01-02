import type { CommitId, StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  ON_TRUNK,
  onCommit,
  putThreeStreamsTogether,
  readStreamWithFiles,
  readTrunkAndBatch,
} from "./own-commits.ts";
import {
  first,
  type MakeWorkspaces,
  STARTING_FILES,
  sealed,
  second,
  third,
  type WorkspacesUnderTest,
} from "./workspaces-under-test.ts";

const ROUND_OWED = { kind: "round_owed" } as const;

type OrderForStream = (
  under: WorkspacesUnderTest,
  stream: StreamId,
  verified: CommitId,
) => Promise<{ readonly kind: string }>;

const putOnTop: OrderForStream = ({ workspaces, project }, stream, verified) =>
  workspaces.putOnTopOfTrunk(project, stream, verified);
const letIn: OrderForStream = ({ workspaces, project }, stream, verified) =>
  workspaces.integrate(project, stream, verified);
const letInOnceFilesPassed: OrderForStream = ({ workspaces, project }, stream, verified) =>
  workspaces.integrate(project, stream, verified, ROUND_OWED);

const ORDERS = [
  { order: "to put it on top of the trunk", give: putOnTop },
  { order: "to let it in", give: letIn },
  { order: "to let it in unless a round is owed", give: letInOnceFilesPassed },
];

type Refused = { readonly stream: StreamId; readonly verified: CommitId; readonly on: CommitId };

async function expectRefusedTwice(
  under: WorkspacesUnderTest,
  give: OrderForStream,
  { stream, verified, on }: Refused,
): Promise<void> {
  const before = await readTrunkAndBatch(under);
  for (const _time of ["first", "second"]) {
    await expect(give(under, stream, verified)).rejects.toThrow(
      new Error(
        `The stream ${stream} stands on the commit ${on} of another stream that is not in the trunk, so it was neither let into the trunk nor put on top of it.`,
      ),
    );
    expect(await readTrunkAndBatch(under)).toEqual(before);
  }
}

async function offerBatchAndLeaveLooseFiles(under: WorkspacesUnderTest): Promise<void> {
  const { workspaces, project } = under;
  for (const stream of [first, second, third]) {
    await workspaces.offer(project, stream, await workspaces.streamHead(project, stream));
    const { path } = await workspaces.locate(project, stream);
    await under.write(path, "loose.txt", "half done\n");
    await under.write(path, "README.md", "Changed by a gate.\n");
  }
}

export function describeStreamsOnOtherStreams(name: string, make: MakeWorkspaces): void {
  describe.each(ORDERS)(`${name}, given the order $order for a stream that stands on another`, ({ give }) => {
    it.each([
      { trunk: "is where they left it", hasMoved: false },
      { trunk: "was moved from outside first", hasMoved: true },
    ])("refuses the middle one and the last and changes nothing when the trunk $trunk", async (trunk) => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { ofFirst, ownOfSecond, ofSecond, ownOfThird, ofThird } = await putThreeStreamsTogether(under);
      await offerBatchAndLeaveLooseFiles(under);
      if (trunk.hasMoved) await under.moveTrunk("prices.txt", "12\n");

      await expectRefusedTwice(under, give, { stream: second, verified: ofSecond, on: ofFirst });
      await expectRefusedTwice(under, give, { stream: third, verified: ofThird, on: ofSecond });
      expect(await workspaces.takeBackToOwnCommits(project, third)).toBe(ownOfThird);
      expect(await workspaces.takeBackToOwnCommits(project, second)).toBe(ownOfSecond);
    });

    it("refuses it also when the verified commit is its own, from before it was put there", async () => {
      const under = await make(STARTING_FILES);
      const { ofFirst, ownOfSecond, ofSecond, ownOfThird } = await putThreeStreamsTogether(under);
      await expectRefusedTwice(under, give, { stream: second, verified: ownOfSecond, on: ofFirst });
      await expectRefusedTwice(under, give, { stream: third, verified: ownOfThird, on: ofSecond });
    });

    it.each([
      { place: "the middle one", stream: second },
      { place: "the last", stream: third },
    ])(
      "refuses $place with a commit sealed on top, verified at that commit or before",
      async ({ stream }) => {
        const under = await make(STARTING_FILES);
        const { ofFirst, ofSecond, ofThird } = await putThreeStreamsTogether(under);
        const older = stream === second ? ofSecond : ofThird;
        const on = stream === second ? ofFirst : ofSecond;
        const newest = await sealed(under, stream, { "prices.txt": "8\n" }, 2);

        for (const verified of [newest, older])
          await expectRefusedTwice(under, give, { stream, verified, on });
      },
    );

    it("names the commit right under it when it was on a lower one too, before or after", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { ofFirst, ofSecond, ofThird } = await putThreeStreamsTogether(under);
      await workspaces.putOwnCommitsOnTopOf(project, third, ofThird, onCommit(ofFirst));
      const onFirst = await workspaces.streamHead(project, third);
      await expectRefusedTwice(under, give, { stream: third, verified: ofThird, on: ofFirst });
      await workspaces.putOwnCommitsOnTopOf(project, third, onFirst, onCommit(ofSecond));

      const verified = await sealed(under, third, { "model.txt": "two books\n" }, 2);
      await expectRefusedTwice(under, give, { stream: third, verified, on: ofSecond });
    });

    it("still refuses the last once the first is in the trunk, and no more once the middle one is", async () => {
      const under = await make(STARTING_FILES);
      const { ofFirst, ofSecond, ofThird } = await putThreeStreamsTogether(under);
      expect(await letIn(under, first, ofFirst)).toStrictEqual({ kind: "merged", commit: ofFirst });
      const { workspaces, project } = under;
      await expect(give(under, third, ofThird)).rejects.toThrow(ofSecond);
      expect(await workspaces.streamHead(project, third)).toBe(ofThird);

      for (const [stream, commit] of [
        [second, ofSecond],
        [third, ofThird],
      ] as const) {
        expect(await putOnTop(under, stream, commit)).toStrictEqual({ kind: "on_top" });
        expect(await letInOnceFilesPassed(under, stream, commit)).toStrictEqual(ROUND_OWED);
        expect(await letIn(under, stream, commit)).toStrictEqual({ kind: "merged", commit });
        expect(await under.trunk()).toBe(commit);
      }
    });
  });

  describeStreamsOffTheOther(name, make);
  describeOthersHeldByTheTrunk(name, make);
}

const WAYS_OFF_THE_OTHER = [
  {
    way: "was taken back",
    leave: ({ workspaces, project }: WorkspacesUnderTest) => workspaces.takeBackToOwnCommits(project, second),
  },
  {
    way: "was put on the trunk with its own commits",
    leave: async ({ workspaces, project }: WorkspacesUnderTest, verified: CommitId) => {
      await workspaces.putOwnCommitsOnTopOf(project, second, verified, ON_TRUNK);
      return workspaces.streamHead(project, second);
    },
  },
];

function describeStreamsOffTheOther(name: string, make: MakeWorkspaces): void {
  describe.each(WAYS_OFF_THE_OTHER)(`${name}, a stream that stood on another and $way`, ({ leave }) => {
    it("enters with its own files alone", async () => {
      const under = await make(STARTING_FILES);
      const { ofSecond } = await putThreeStreamsTogether(under);
      const own = await leave(under, ofSecond);

      expect(await putOnTop(under, second, own)).toStrictEqual({ kind: "on_top" });
      expect(await letIn(under, second, own)).toStrictEqual({ kind: "merged", commit: own });
      expect(await under.trunk()).toBe(own);
      expect(await under.workspaces.trunkFile(under.project, "endpoint.txt")).toBe("GET /books\n");
      expect(await under.workspaces.trunkFile(under.project, "model.txt")).toBeUndefined();
    });

    it.each(ORDERS)("is rebased with its own files alone by the order $order", async ({ give }) => {
      const under = await make(STARTING_FILES);
      const { ofSecond } = await putThreeStreamsTogether(under);
      const own = await leave(under, ofSecond);
      await under.moveTrunk("prices.txt", "12\n");
      const onto = await under.trunk();

      const outcome = await give(under, second, own);
      const { head, files } = await readStreamWithFiles(under, second);
      expect(outcome).toStrictEqual({ kind: "rebased", head, onto });
      expect(files).toMatchObject({ "endpoint.txt": "GET /books\n", "prices.txt": "12\n" });
      expect(files["model.txt"]).toBeUndefined();
      expect(await letIn(under, second, head)).toStrictEqual({ kind: "merged", commit: head });
      expect(await under.workspaces.trunkFile(under.project, "model.txt")).toBeUndefined();
    });
  });
}

function describeOthersHeldByTheTrunk(name: string, make: MakeWorkspaces): void {
  describe(`${name}, a stream on another that the trunk holds`, () => {
    it.each(ORDERS)("is put on a trunk that moved on since by the order $order", async ({ give }) => {
      const under = await make(STARTING_FILES);
      const { ofFirst, ofSecond } = await putThreeStreamsTogether(under);
      await letIn(under, first, ofFirst);
      await under.moveTrunk("prices.txt", "12\n");
      const onto = await under.trunk();

      const outcome = await give(under, second, ofSecond);
      const head = await under.workspaces.streamHead(under.project, second);
      expect(outcome).toStrictEqual({ kind: "rebased", head, onto });
      expect((await under.workspaces.changes(under.project, second, head)).paths).toEqual(["endpoint.txt"]);
    });

    it("is answered as any other when the trunk holds its own head too, with its workspace and without", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { ownOfSecond, ofSecond, ofThird } = await putThreeStreamsTogether(under);
      await workspaces.offer(project, third, ofThird);
      await under.moveTrunkBackTo(ofThird);

      for (const verified of [ofSecond, ownOfSecond])
        expect(await putOnTop(under, second, verified)).toStrictEqual({ kind: "in_trunk", commit: ofSecond });
      for (const give of [letInOnceFilesPassed, letIn])
        expect(await give(under, second, ofSecond)).toStrictEqual({ kind: "merged", commit: ofSecond });
      await expect(workspaces.locate(project, second)).rejects.toThrow(second);
      expect(await putOnTop(under, second, ofSecond)).toStrictEqual({ kind: "in_trunk", commit: ofSecond });
      expect(await under.trunk()).toBe(ofThird);
    });

    it.each(ORDERS)("fails for a workspace that was lost, by the order $order", async ({ give }) => {
      const under = await make(STARTING_FILES);
      const { ofSecond } = await putThreeStreamsTogether(under);
      await under.workspaces.discard(under.project, second);

      await expect(give(under, second, ofSecond)).rejects.toThrow(
        new Error("The workspace of the stream stream-2 is missing."),
      );
    });
  });
}
