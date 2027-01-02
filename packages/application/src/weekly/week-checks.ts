import { clip } from "../agent/ask-runtime.ts";
import { WaitGivenUp } from "../agent/closing.ts";
import { saidBy } from "../log/troubles.ts";
import type { Application } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import type { Days } from "../readings/signal.ts";
import type { ChecksOfWeek } from "../readings/week-reading.ts";

export async function askForChecksOfWeek(
  app: Pick<Application, "checks">,
  project: ProjectConfig,
  names: readonly string[] | undefined,
  days: Days,
): Promise<{ readonly checks?: ChecksOfWeek }> {
  if (names === undefined) return {};
  try {
    const each = await app.checks.listScheduledChecks(project, { names, ...days });
    return { checks: { kind: "told", each } };
  } catch (failure) {
    if (failure instanceof WaitGivenUp) throw failure;
    return { checks: { kind: "not_told", why: clip(saidBy(failure)) } };
  }
}
