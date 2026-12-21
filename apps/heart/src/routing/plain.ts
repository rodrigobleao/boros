import type { AiHealth, RuntimeTool } from "@boros/shared";
import { formatWhen } from "../notifications/format";
import type { AvailabilityCause } from "../runtimes/types";

const isolation = "Run boros doctor to check isolation.";
const signIn = "Sign in to the runtime.";
const enable = "Enable the runtime on the AI page.";

export function explainSetup(
  tool: Pick<RuntimeTool, "installed" | "login" | "isolated" | "enabled">,
): Pick<RuntimeTool, "setup" | "nextStep"> {
  const setup = [
    { step: "install", done: tool.installed, action: "Install the runtime on this Mac." },
    { step: "login", done: tool.login === "ok", action: signIn },
    { step: "isolate", done: tool.isolated, action: isolation },
    { step: "enable", done: tool.enabled, action: enable },
  ] as const;
  return { setup: [...setup], nextStep: setup.find((s) => !s.done)?.action ?? null };
}

type Explanation = { plain: string; action: string };
const rests: Record<AvailabilityCause, Explanation> = {
  rate_limit: { plain: "This AI reached its usage limit.", action: "Wait for the limit to reset." },
  auth: { plain: "The runtime could not sign in.", action: signIn },
  unreachable: { plain: "The service could not be reached.", action: "Check the connection." },
  context_overflow: { plain: "The request was too long for this AI.", action: "Shorten the request." },
};

export function explainHealth(health: AiHealth, cause: AvailabilityCause | null): Explanation {
  switch (health.state) {
    case "ok":
      return { plain: "This AI is ready.", action: "No action needed." };
    case "disabled":
      return { plain: "The runtime is disabled.", action: enable };
    case "not_installed":
      return { plain: "The runtime is missing from this Mac.", action: "Install the runtime." };
    case "not_isolated":
      return { plain: "The runtime has not passed the isolation test.", action: isolation };
    case "resting": {
      const { plain, action } = cause
        ? rests[cause]
        : { plain: "This AI is temporarily unavailable.", action: "Wait and try again." };
      const until = health.restingUntil ? formatWhen(health.restingUntil, { now: new Date() }) : null;
      return { plain: until ? `${plain} It rests until ${until}.` : plain, action };
    }
  }
}

export function explainQuota(quota: RuntimeTool["quota"]): string {
  const readings = [];
  if (quota?.session.usedPct != null) readings.push(`${quota.session.usedPct}% of the session quota`);
  if (quota?.weekly.usedPct != null) readings.push(`${quota.weekly.usedPct}% of the weekly quota`);
  return readings.length ? `You have used ${readings.join(" and ")}.` : "Quota is unknown.";
}
