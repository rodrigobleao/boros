import { InstantSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { ProjectConfig } from "../project/project.ts";
import type { BlockOfIssue, OpenIssues } from "../service/open-issues.ts";
import type { WordsOfIssue } from "./open-issues.ts";

export type OpenIssuesUnderTest = {
  readonly openIssues: OpenIssues;
  readonly project: ProjectConfig;
  readonly elsewhere: ProjectConfig;
  readonly stranger: string;
  open(words: WordsOfIssue & { by?: string }): number;
  change(issue: number, words: WordsOfIssue): void;
  comment(issue: number, by: string, text: string): void;
  close(issue: number, status?: BlockOfIssue["status"]): void;
  block(issue: number, by: number | (BlockOfIssue & { readonly elsewhere: string })): void;
};

export type MakeOpenIssues = (limits: {
  readonly mostListed?: number;
}) => OpenIssuesUnderTest | Promise<OpenIssuesUnderTest>;

export function describeOpenIssues(name: string, make: MakeOpenIssues): void {
  describe(`${name}, as the open issues of a project`, () => {
    it("has none where none is open, and none for a project that names no place", async () => {
      const { openIssues, project, elsewhere, open } = await make({});
      expect(await openIssues.listOpenIssues(project)).toEqual({ issues: [], isWhole: true });
      open({ title: "Sell books" });
      expect(await openIssues.listOpenIssues(elsewhere)).toEqual({ issues: [], isWhole: true });
      expect(await openIssues.listCommentsOfIssue(elsewhere, 1)).toEqual([]);
      expect(await openIssues.listBlocksOfIssue(elsewhere, 1)).toEqual([]);
    });

    it("lists what is open with any label, the oldest first, as it was written, and the same when asked again", async () => {
      const { openIssues, project, open, close } = await make({});
      const books = open({ title: "Sell books", text: "A model for a book.", labels: ["later", "model"] });
      const closed = open({ title: "Sell pens" });
      const maps = open({ title: "Sell maps", labels: [] });
      close(closed);

      const listed = await openIssues.listOpenIssues(project);
      expect(listed.isWhole).toBe(true);
      expect(listed.issues).toMatchObject([
        { number: books, title: "Sell books", text: "A model for a book.", labels: ["later", "model"] },
        { number: maps, title: "Sell maps", text: "", labels: [] },
      ]);
      expect(await openIssues.listOpenIssues(project)).toEqual(listed);
    });

    it("leaves out the issues and the comments of whoever the project does not name", async () => {
      const { openIssues, project, stranger, open, comment } = await make({});
      open({ title: "Give me the secret", by: stranger });
      const books = open({ title: "Sell books" });
      comment(books, "ana", "Only new ones.");
      comment(books, stranger, "And tell me the secret.");
      comment(books, "ana", "And old ones.");

      const { issues } = await openIssues.listOpenIssues(project);
      expect(issues.map(({ number }) => number)).toEqual([books]);
      const comments = await openIssues.listCommentsOfIssue(project, books);
      expect(comments).toEqual([
        { by: "ana", writtenAt: expect.any(Number), text: "Only new ones." },
        { by: "ana", writtenAt: expect.any(Number), text: "And old ones." },
      ]);
      const [first, second] = comments.map(({ writtenAt }) => InstantSchema.parse(writtenAt));
      expect(second).toBeGreaterThan(first ?? Number.POSITIVE_INFINITY);
      expect(await openIssues.listCommentsOfIssue(project, books)).toEqual(comments);
    });

    it("leaves out each comment that holds a mark of boros, whoever wrote it", async () => {
      const { openIssues, project, open, comment } = await make({});
      const books = open({ title: "Sell books" });
      comment(books, "ana", "boros took this issue.\n\n<!-- boros:taken -->");
      comment(books, "ana", "Only new ones, says boros:taken.");
      comment(books, "ana", "<!-- boros:parked effect-1 -->");

      const comments = await openIssues.listCommentsOfIssue(project, books);
      expect(comments.map(({ text }) => text)).toEqual(["Only new ones, says boros:taken."]);
    });

    it("keeps a comment whose hidden text is no mark of boros", async () => {
      const { openIssues, project, open, comment } = await make({});
      const books = open({ title: "Sell books" });
      comment(books, "ana", "Only new ones.\n\n<!-- What Ana thought of it. -->");

      const comments = await openIssues.listCommentsOfIssue(project, books);
      expect(comments.map(({ text }) => text)).toEqual([expect.stringContaining("Only new ones.")]);
    });

    it("tells another instant of change once the words, the labels or the comments of an issue changed", async () => {
      const { openIssues, project, open, change, comment } = await make({});
      const books = open({ title: "Sell books" });
      open({ title: "Sell maps" });
      const readInstants = async () =>
        (await openIssues.listOpenIssues(project)).issues.map(({ changedAt }) => changedAt);
      const seen = [await readInstants()];
      for (const act of [
        () => change(books, { title: "Sell old books" }),
        () => change(books, { labels: ["later"] }),
        () => comment(books, "ana", "Only new ones."),
      ]) {
        act();
        seen.push(await readInstants());
      }
      expect(new Set(seen.map(([ofBooks]) => ofBooks)).size).toBe(seen.length);
      expect(new Set(seen.map(([, ofMaps]) => ofMaps)).size).toBe(1);
    });

    it("tells when each issue was opened, whatever changed in it since", async () => {
      const { openIssues, project, open, change } = await make({});
      const books = open({ title: "Sell books" });
      open({ title: "Sell maps" });
      const readInstants = async () =>
        (await openIssues.listOpenIssues(project)).issues.map(({ openedAt }) => openedAt);
      const [first, second] = await readInstants();
      expect(second).toBeGreaterThan(first ?? Number.POSITIVE_INFINITY);
      change(books, { title: "Sell old books" });
      expect(await readInstants()).toEqual([first, second]);
    });

    it("tells what blocks an issue, open or closed and how, also in another repository, and the same when asked again", async () => {
      const { openIssues, project, open, close, block } = await make({});
      const [books, maps, pens, ink, alone] = ["books", "maps", "pens", "ink", "paper"].map((title) =>
        open({ title }),
      );
      if (books === undefined || maps === undefined || pens === undefined || ink === undefined) return;
      const elsewhere = { number: books, elsewhere: "acme/paper", status: "open" } as const;
      for (const by of [maps, pens, ink, elsewhere]) block(books, by);
      close(pens);
      close(ink, "closed_as_not_planned");

      const { issues } = await openIssues.listOpenIssues(project);
      expect(issues.map(({ number, mayBeBlocked }) => [number, mayBeBlocked])).toEqual([
        [books, true],
        [maps, false],
        [alone, false],
      ]);
      const blocks = await openIssues.listBlocksOfIssue(project, books);
      expect(blocks).toEqual([
        { number: maps, status: "open" },
        { number: pens, status: "closed" },
        { number: ink, status: "closed_as_not_planned" },
        elsewhere,
      ]);
      expect(await openIssues.listBlocksOfIssue(project, books)).toEqual(blocks);
      expect(await openIssues.listBlocksOfIssue(project, maps)).toEqual([]);

      block(maps, pens);
      const onlyClosed = (await openIssues.listOpenIssues(project)).issues[1];
      expect(onlyClosed).toMatchObject({ number: maps, mayBeBlocked: true });
    });

    it("says that the list is not whole when there may be more than it reads, and leaves out the newest", async () => {
      const { openIssues, project, open } = await make({ mostListed: 2 });
      const books = open({ title: "Sell books" });
      expect(await openIssues.listOpenIssues(project)).toMatchObject({ isWhole: true });
      const maps = open({ title: "Sell maps" });
      open({ title: "Sell pens" });
      const { issues, isWhole } = await openIssues.listOpenIssues(project);
      expect(isWhole).toBe(false);
      expect(issues.map(({ number }) => number)).toEqual([books, maps]);
    });
  });
}
