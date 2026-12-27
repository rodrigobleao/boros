import { CommitIdSchema } from "@boros/kernel";
import { gitOutput } from "@boros/workspace-git";
import { createRemote, pushedElsewhere } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compose } from "./compose.ts";
import { installTestProject, type TestInstallation } from "./testing/installation.ts";

const checkoutOfBoros = vi.hoisted(() => ({ folder: "" }));
vi.mock("./commit.ts", async (original) => ({
  ...(await original<typeof import("./commit.ts")>()),
  get THIS_BOROS() {
    return checkoutOfBoros.folder;
  },
}));

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
});
afterEach(() => {
  installed.remove();
});

describe("the code of boros, once the adapters are put together", () => {
  it("is asked of the checkout that this boros runs from, which is not the repository of a project", async () => {
    const { folder, project } = installed;
    const stoppedUnder = await gitOutput(project.repository, ["rev-parse", "main"]);
    checkoutOfBoros.folder = await createRemote(folder, project.repository);
    const running = await pushedElsewhere(folder, checkoutOfBoros.folder, "a-rule.grit", "mended\n");
    const app = compose(installed);
    try {
      const changed = await app.codeOfBoros.pathsChangedInBoros(
        CommitIdSchema.parse(stoppedUnder),
        CommitIdSchema.parse(running),
      );
      expect(changed).toStrictEqual({ kind: "told", paths: ["a-rule.grit"] });
    } finally {
      await app.store.close();
    }
  });
});
