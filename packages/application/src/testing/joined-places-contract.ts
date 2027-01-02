import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { LINES_SHOWN_AROUND_JOINED_PLACE } from "../merge/joined-place.ts";
import { clashOfTwoPrices, MANY_CHARS, readPlaceOfStream, wishOf } from "./joined-clash-orders.ts";
import {
  first,
  type MakeWorkspaces,
  STARTING_FILES,
  sealed,
  second,
  type WorkspacesUnderTest,
} from "./workspaces-under-test.ts";

const LINES_OF_LIST = 40;

const PLACE_OF_TWO_PRICES = {
  path: "prices.txt",
  line: 1,
  base: "10\n20\n",
  trunk: "12\n20\n",
  stream: "10\n25\n",
  result: "12\n25\n",
  before: "",
  after: "",
};

function numberedLines(from: number, until: number): string {
  return Array.from({ length: until - from + 1 }, (_, index) => `line ${from + index}\n`).join("");
}

function textsOf(...texts: readonly string[]) {
  return texts.map((text) => ({ kind: "text", text }));
}

async function joinFirstStream({ workspaces, project }: WorkspacesUnderTest, verified: CommitId) {
  const outcome = await workspaces.putOnTopOfTrunk(project, first, verified, wishOf(MANY_CHARS));
  if (outcome.kind !== "joined") throw new Error(`Nothing was joined: ${outcome.kind}.`);
  return outcome;
}

export function describeReadingJoinedPlaces(name: string, make: MakeWorkspaces): void {
  describe(`${name}, reading again the places that were joined`, () => {
    it("answers one place with its base, what each side made of it and the result, and what the trunk did to the file", async () => {
      const { under, verified } = await clashOfTwoPrices(make);
      const joining = await joinFirstStream(under, verified);

      expect(await under.workspaces.readJoinedPlaces(under.project, joining)).toEqual({
        places: [PLACE_OF_TWO_PRICES],
        files: [
          { path: "prices.txt", commitsOfTrunk: 1, newestSubjects: textsOf("Change prices.txt elsewhere") },
        ],
      });
    });

    it("answers two places of a file in the order of its lines, the first near its start and the last at its end, each with the lines around it", async () => {
      const last = LINES_OF_LIST;
      const under = await make({ "list.txt": numberedLines(1, last) });
      const verified = await sealed(under, first, {
        "list.txt": `${numberedLines(1, 2)}of the stream\n${numberedLines(3, last - 1)}last\n`,
      });
      await under.moveTrunk(
        "list.txt",
        `${numberedLines(1, 2)}of the trunk\n${numberedLines(3, last - 2)}last but one\nline ${last}\n`,
      );
      const joining = await joinFirstStream(under, verified);

      const shown = LINES_SHOWN_AROUND_JOINED_PLACE;
      const { places } = await under.workspaces.readJoinedPlaces(under.project, joining);
      expect(places).toEqual([
        {
          path: "list.txt",
          line: 3,
          base: "",
          trunk: "of the trunk\n",
          stream: "of the stream\n",
          result: "of the trunk\nof the stream\n",
          before: numberedLines(1, 2),
          after: numberedLines(3, 2 + shown),
        },
        {
          path: "list.txt",
          line: last + 1,
          base: numberedLines(last - 1, last),
          trunk: `last but one\nline ${last}\n`,
          stream: `line ${last - 1}\nlast\n`,
          result: "last but one\nlast\n",
          before: numberedLines(last - 1 - shown, last - 2),
          after: "",
        },
      ]);
    });

    it("answers the places of two files in the order of their paths, and nothing of a file that did not clash", async () => {
      const under = await make({ ...STARTING_FILES, "prices.txt": "10\n20\n" });
      const files = { "prices.txt": "10\n25\n", "README.md": "A shop.\nBooks.\n", "model.txt": "a book\n" };
      const verified = await sealed(under, first, files);
      await under.moveTrunk("prices.txt", "12\n20\n");
      await under.moveTrunk("README.md", "A shop.\nMaps.\n");
      await under.moveTrunk("notes.txt", "open late\n");
      const joining = await joinFirstStream(under, verified);

      expect(await under.workspaces.readJoinedPlaces(under.project, joining)).toEqual({
        places: [
          {
            path: "README.md",
            line: 2,
            base: "",
            trunk: "Maps.\n",
            stream: "Books.\n",
            result: "Maps.\nBooks.\n",
            before: "A shop.\n",
            after: "",
          },
          PLACE_OF_TWO_PRICES,
        ],
        files: [
          { path: "README.md", commitsOfTrunk: 1, newestSubjects: textsOf("Change README.md elsewhere") },
          { path: "prices.txt", commitsOfTrunk: 1, newestSubjects: textsOf("Change prices.txt elsewhere") },
        ],
      });
    });

    it("names the commits of the trunk that changed the file since the stream started, newest first, and no other", async () => {
      const under = await make({ ...STARTING_FILES, "prices.txt": "1\n20\n" });
      await under.moveTrunk("prices.txt", "10\n20\n");
      await under.workspaces.trunkHead(under.project);
      const verified = await sealed(under, first, { "prices.txt": "10\n25\n" });
      const entering = await sealed(under, second, { "prices.txt": "11\n20\n" });
      const entered = await under.workspaces.integrate(under.project, second, entering);
      expect(entered).toMatchObject({ kind: "merged" });
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      await under.moveTrunk("prices.txt", "12\n20\n");
      const joining = await joinFirstStream(under, verified);

      const { files } = await under.workspaces.readJoinedPlaces(under.project, joining);
      const newestSubjects = textsOf("Change prices.txt elsewhere", "Do the step 1");
      expect(files).toEqual([{ path: "prices.txt", commitsOfTrunk: 2, newestSubjects }]);
    });

    it("answers the same when asked twice, and changes nothing by asking", async () => {
      const { under, verified, before } = await clashOfTwoPrices(make);
      const { workspaces, project } = under;
      const joining = await joinFirstStream(under, verified);
      await under.write(before.path, "loose.txt", "left by a run\n");
      const placeOfStream = await readPlaceOfStream(under, first);

      const answered = await workspaces.readJoinedPlaces(project, joining);
      expect(answered.places).toEqual([PLACE_OF_TWO_PRICES]);
      expect(await workspaces.readJoinedPlaces(project, joining)).toEqual(answered);
      expect(await readPlaceOfStream(under, first)).toEqual(placeOfStream);
    });

    it("answers each of two joinings in a row, the first one also once the trunk and the branch moved on", async () => {
      const { under, verified } = await clashOfTwoPrices(make);
      const { workspaces, project } = under;
      const joining = await joinFirstStream(under, verified);
      await under.moveTrunk("prices.txt", "14\n20\n");
      const later = await joinFirstStream(under, joining.head);

      const oneCommit = [{ path: "prices.txt", commitsOfTrunk: 1 }];
      const ofFirst = await workspaces.readJoinedPlaces(project, joining);
      expect(ofFirst).toMatchObject({ places: [PLACE_OF_TWO_PRICES], files: oneCommit });
      const madeLater = { base: "12\n20\n", trunk: "14\n20\n", stream: "12\n25\n", result: "14\n25\n" };
      const ofLater = await workspaces.readJoinedPlaces(project, later);
      expect(ofLater).toMatchObject({
        places: [{ ...PLACE_OF_TWO_PRICES, ...madeLater }],
        files: oneCommit,
      });
    });

    it("answers the same once the joining was taken back", async () => {
      const { under, verified } = await clashOfTwoPrices(make);
      const { workspaces, project } = under;
      const joining = await joinFirstStream(under, verified);
      await workspaces.putOnTopOfTrunk(project, first, verified);

      expect(await workspaces.streamHead(project, first)).toBe(verified);
      const { places } = await workspaces.readJoinedPlaces(project, joining);
      expect(places).toEqual([PLACE_OF_TWO_PRICES]);
    });

    it.each(["head", "from", "onto"] as const)(
      "fails with a sentence that names the commit when the repository does not hold `%s`",
      async (missing) => {
        const { under, verified } = await clashOfTwoPrices(make);
        const joining = await joinFirstStream(under, verified);
        const unknown = CommitIdSchema.parse("f".repeat(40));

        await expect(
          under.workspaces.readJoinedPlaces(under.project, { ...joining, [missing]: unknown }),
        ).rejects.toThrow(`The commit ${unknown} is not in the repository.`);
      },
    );

    it("fails for a commit that no place was joined in, and never answers that there was nothing to read", async () => {
      const { under, verified } = await clashOfTwoPrices(make);
      const { workspaces, project } = under;
      const { from, onto } = await joinFirstStream(under, verified);
      const notJoined = (head: CommitId, trunk: CommitId) =>
        `The commit ${head} is not one where places of the work at ${from} were joined with the trunk at ${trunk}.`;
      await expect(workspaces.readJoinedPlaces(project, { head: from, from, onto })).rejects.toThrow(
        notJoined(from, onto),
      );

      const start = await workspaces.trunkCommitUnder(project, first, from);
      const withoutClash = { head: from, from, onto: start };
      await expect(workspaces.readJoinedPlaces(project, withoutClash)).rejects.toThrow(
        notJoined(from, start),
      );
    });

    it("fails for work that cannot be joined with the trunk", async () => {
      const under = await make({ ...STARTING_FILES, "prices.txt": "10\n20\n" });
      const { workspaces, project } = under;
      const from = await sealed(under, first, { "prices.txt": "11\n20\n" });
      await under.moveTrunk("prices.txt", "12\n20\n");
      const onto = await workspaces.trunkHead(project);

      await expect(workspaces.readJoinedPlaces(project, { head: from, from, onto })).rejects.toThrow(
        `The work at ${from} cannot be joined with the trunk at ${onto}, so the commit ${from} is not what joining them made.`,
      );
    });
  });
}
