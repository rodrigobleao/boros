import { addedLinesOfPatch, type CommitId, type StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { PlaceForStream } from "../merge/way-onto-trunk.ts";
import { ON_TRUNK, onCommit, sealTwoStreams } from "./own-commits.ts";
import {
  first,
  type MakeWorkspaces,
  roundOf,
  STARTING_FILES,
  sealed,
  second,
  third,
  type WorkspacesUnderTest,
} from "./workspaces-under-test.ts";

const PATCH_OF_SECOND = [
  "--- /dev/null",
  "+++ b/endpoint.txt",
  "+GET /books",
  "--- /dev/null",
  "+++ b/notes.txt",
  "+one",
];
const ADDED_BY_SECOND = [
  { file: { kind: "named", path: "endpoint.txt" }, line: 1, text: "GET /books" },
  { file: { kind: "named", path: "notes.txt" }, line: 1, text: "one" },
];
const CHANGE_OF_SECOND = { patch: PATCH_OF_SECOND, added: ADDED_BY_SECOND };

const PATCH_OF_NEW_PRICE = ["--- a/prices.txt", "+++ b/prices.txt", "-10", "+12"];
const ADDED_BY_NEW_PRICE = { file: { kind: "named", path: "prices.txt" }, line: 1, text: "12" };
const CHANGE_OF_PRICE = { patch: PATCH_OF_NEW_PRICE, added: [ADDED_BY_NEW_PRICE] };

async function readWhatRoundIsTold(under: WorkspacesUnderTest, stream: StreamId, round: number) {
  const { workspaces, project } = under;
  const { commit, patch } = await workspaces.candidate(project, stream, roundOf(round));
  const written = await under.readPatch(patch);
  const added = await workspaces.added(project, stream, commit);
  expect(addedLinesOfPatch(written)).toEqual(added);
  return { patch: written.split("\n").filter((line) => /^[+-]/.test(line)), added };
}

async function putOnPlace(
  { workspaces, project }: WorkspacesUnderTest,
  stream: StreamId,
  verified: CommitId,
  place: PlaceForStream,
): Promise<CommitId> {
  const outcome = await workspaces.putOwnCommitsOnTopOf(project, stream, verified, place);
  expect(outcome.kind).toBe("rebased");
  return workspaces.streamHead(project, stream);
}

export function describeOwnChangeToldToGates(name: string, make: MakeWorkspaces): void {
  describe(`${name}, telling the gates what a stream that stands on another changed`, () => {
    it("tells its own change alone, loose work and all, and still answers the commit of the trunk under it", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const trunk = await under.trunk();
      const { other, verified } = await sealTwoStreams(under);
      await putOnPlace(under, second, verified, onCommit(other));
      expect(await readWhatRoundIsTold(under, second, 1)).toEqual(CHANGE_OF_SECOND);
      expect(await readWhatRoundIsTold(under, second, 1)).toEqual(CHANGE_OF_SECOND);

      const { path } = await workspaces.locate(project, second);
      await under.write(path, "prices.txt", "12\n");
      expect(await readWhatRoundIsTold(under, second, 2)).toEqual({
        patch: [...PATCH_OF_SECOND, ...PATCH_OF_NEW_PRICE],
        added: [...ADDED_BY_SECOND, ADDED_BY_NEW_PRICE],
      });
      expect(await workspaces.trunkCommitUnder(project, second)).toBe(trunk);
    });

    it("tells the same once the stream under it is in the trunk, and after the trunk went on", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { other, verified } = await sealTwoStreams(under);
      await putOnPlace(under, second, verified, onCommit(other));
      await workspaces.integrate(project, first, other);
      expect(await readWhatRoundIsTold(under, second, 1)).toEqual(CHANGE_OF_SECOND);
      expect(await workspaces.trunkCommitUnder(project, second)).toBe(other);

      await under.moveTrunk("README.md", "A shop, with maps.\n");
      await workspaces.trunkHead(project);
      expect(await readWhatRoundIsTold(under, second, 2)).toEqual(CHANGE_OF_SECOND);
    });

    it("tells the same when it is put on a third stream, and then on the trunk", async () => {
      const under = await make(STARTING_FILES);
      const { other, verified } = await sealTwoStreams(under);
      const last = await sealed(under, third, { "prices.txt": "12\n" });
      const placed = await putOnPlace(under, second, verified, onCommit(other));
      const moved = await putOnPlace(under, second, placed, onCommit(last));
      expect(await readWhatRoundIsTold(under, second, 1)).toEqual(CHANGE_OF_SECOND);

      await putOnPlace(under, second, moved, ON_TRUNK);
      expect(await readWhatRoundIsTold(under, second, 2)).toEqual(CHANGE_OF_SECOND);
    });

    it("tells the same after it was taken back, compared with the trunk again", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { other, verified } = await sealTwoStreams(under);
      await putOnPlace(under, second, verified, onCommit(other));

      await workspaces.takeBackToOwnCommits(project, second);
      expect(await readWhatRoundIsTold(under, second, 1)).toEqual(CHANGE_OF_SECOND);
    });

    it("tells the change on top of the nearest stream in a line of them, whichever of them it was on first", async () => {
      const under = await make(STARTING_FILES);
      const { other, verified } = await sealTwoStreams(under);
      const last = await sealed(under, third, { "prices.txt": "12\n" });
      const middle = await putOnPlace(under, second, verified, onCommit(other));
      const low = await putOnPlace(under, third, last, onCommit(other));
      const top = await putOnPlace(under, third, low, onCommit(middle));
      expect(await readWhatRoundIsTold(under, third, 1)).toEqual(CHANGE_OF_PRICE);

      await putOnPlace(under, third, top, onCommit(other));
      expect(await readWhatRoundIsTold(under, third, 2)).toEqual(CHANGE_OF_PRICE);
    });

    it("tells a step that was sealed on top of the other along with its own commits, and nothing of the other", async () => {
      const under = await make(STARTING_FILES);
      const { other, verified } = await sealTwoStreams(under);
      await putOnPlace(under, second, verified, onCommit(other));
      await sealed(under, second, { "prices.txt": "12\n" }, 3);

      expect(await readWhatRoundIsTold(under, second, 1)).toEqual({
        patch: [...PATCH_OF_SECOND, ...PATCH_OF_NEW_PRICE],
        added: [...ADDED_BY_SECOND, ADDED_BY_NEW_PRICE],
      });
    });

    it("tells a stream that was never on another its change since it left the trunk, whatever entered since", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { other } = await sealTwoStreams(under);
      expect(await readWhatRoundIsTold(under, second, 1)).toEqual(CHANGE_OF_SECOND);

      await workspaces.integrate(project, first, other);
      expect(await readWhatRoundIsTold(under, second, 2)).toEqual(CHANGE_OF_SECOND);
    });
  });
}
