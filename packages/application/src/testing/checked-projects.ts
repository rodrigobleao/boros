import type { CommitId } from "@boros/kernel";
import type { TrunkJudgement } from "../gates/remote-checks.ts";
import { type ProjectConfig, ProjectConfigSchema } from "../project/project.ts";
import { FakeChecks } from "./checks.ts";
import { TEST_PROJECT } from "./projects.ts";

const checks = { repository: "acme/shop", certain: ["mutation"] };

export const PROJECT_CHECKED_ONCE_WHOLE = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
  checks,
});

export const PROJECT_CHECKED_AFTER_EVERY_STEP = ProjectConfigSchema.parse({
  ...PROJECT_CHECKED_ONCE_WHOLE,
  checks: { ...checks, everyStep: true },
});

export class ChecksWithTrunkReadApart extends FakeChecks {
  readonly trunksRead: CommitId[] = [];

  override async judgeTrunk(_project: ProjectConfig, commit: CommitId): Promise<TrunkJudgement> {
    this.trunksRead.push(commit);
    return { kind: "passed" };
  }
}
