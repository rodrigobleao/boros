import { describe, expect, it } from "vitest";
import { first, labelOf, type MakeWorkspaces, STARTING_FILES } from "./workspaces-under-test.ts";

export function describeIssueReferencesInMessage(name: string, make: MakeWorkspaces): void {
  describe(`${name}, writing the lines that a request asks for in the message of a commit`, () => {
    it("ends the message with them, once each and each on a line of its own, in their order, the same when sealed twice", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const label = {
        ...labelOf(1),
        madeBy: "fake",
        issueReferencesAskedByIntent: ["Refs #2298", "Refs\n#12"],
      };
      const { path } = await workspaces.prepare(project, first);
      await under.write(path, "model.txt", "a book\n");
      await workspaces.seal(project, first, label);

      const message = await under.messageOfLastSeal(first);
      const lines = message.split("\n");
      expect(lines[0]).toBe("Do the step 1");
      expect(lines.slice(-2)).toEqual(["Refs #2298", "Refs #12"]);
      expect(lines.filter((line) => /#(?:2298|12)\b/.test(line))).toHaveLength(2);

      await workspaces.seal(project, first, label);
      expect(await under.messageOfLastSeal(first)).toBe(message);
    });

    it("writes none of them when the request asks for none", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const { path } = await workspaces.prepare(project, first);
      await under.write(path, "model.txt", "a book\n");
      await workspaces.seal(project, first, labelOf(1));
      const withoutTheField = await under.messageOfLastSeal(first);

      const other = await make(STARTING_FILES);
      const opened = await other.workspaces.prepare(other.project, first);
      await other.write(opened.path, "model.txt", "a book\n");
      await other.workspaces.seal(other.project, first, { ...labelOf(1), issueReferencesAskedByIntent: [] });
      expect(await other.messageOfLastSeal(first)).toBe(withoutTheField);
    });
  });
}
