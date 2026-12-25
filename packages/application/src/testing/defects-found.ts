import type { DefectsReport } from "@boros/kernel";
import { ProjectConfigSchema } from "../project.ts";
import { FakeDefectIssues } from "./defect-issues.ts";
import { type TestApplication, testApplication } from "./fakes.ts";
import { historyOf, stream } from "./requests.ts";
import {
  changeOfNamedTier,
  findDefectsIn,
  PROJECT_WITH_ISSUES,
  READ_AGAIN_POLICY,
  reportsOfDefectsIn,
} from "./second-readings.ts";

export const PROJECT_WITH_BOTH = ProjectConfigSchema.parse({ ...PROJECT_WITH_ISSUES, improve: {} });

export function applicationWhoseReadingFindsDefects(
  parts: Parameters<typeof testApplication>[0],
): TestApplication & { readonly defectIssues: FakeDefectIssues } {
  const defectIssues = new FakeDefectIssues();
  const app = testApplication({ policy: READ_AGAIN_POLICY, ...parts, defectIssues });
  app.world.onChange = changeOfNamedTier;
  findDefectsIn(app.world, stream);
  return { ...app, defectIssues };
}

export async function reportsOf(app: TestApplication): Promise<DefectsReport[]> {
  return reportsOfDefectsIn(await historyOf(app, stream));
}

export async function mendingStreamsOf(app: TestApplication) {
  const streams = await app.store.transaction((tx) => tx.streams());
  return streams.filter((each) => each !== stream);
}
