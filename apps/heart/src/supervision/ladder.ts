import type { Decision, Observation, StepRecord } from "./types";

/**
 * The supervision ladder (HEART-107): what to do with an attempt, from one sample and the steps already taken on it.
 *
 * - A stalled attempt is (a) nudged, then (b) killed and resumed, then (c) escalated. Only steps taken since the
 *   attempt's last progress count, so an attempt that recovered after a nudge starts over at (a) on its next stall.
 * - A lost process (the tool's process is gone, or its pid now belongs to another process) skips the nudge: (b), or
 *   (c) when the attempt was already killed and resumed since its last progress.
 * - An attempt over its cap resumes with a wrap-up the first time and escalates the second.
 * - A stalled tool (no CPU, no output) skips the nudge (HEART-122): its process tree is killed and the attempt goes on.
 * - An attempt that would be killed and resumed, but has no process boros could kill, escalates instead: resuming its
 *   session while its agent may still run would put two agents in one session.
 * - Nothing follows an escalation: the attempt is someone else's now.
 */
export function decide(obs: Observation, history: readonly StepRecord[]): Decision {
  if (history.some((h) => h.step === "escalate")) return { step: null };
  const sinceProgress = history.filter((h) => h.at >= obs.progressAt);
  if (obs.lost) {
    if (sinceProgress.some((h) => h.step === "kill-and-resume"))
      return { step: "escalate", reason: "its process was lost again after it was killed and resumed" };
    return {
      step: "kill-and-resume",
      reason: "its agent's or tool's process is gone, or its pid belongs to another process",
    };
  }
  if (obs.overCap) {
    if (history.some((h) => h.step === "resume-with-wrap-up"))
      return { step: "escalate", reason: "it reached the attempt cap a second time" };
    return { step: "resume-with-wrap-up", reason: "it reached the attempt cap" };
  }
  if (obs.state !== "stalled") return { step: null };
  if (sinceProgress.some((h) => h.step === "kill-and-resume"))
    return { step: "escalate", reason: "it stalled again after it was killed and resumed" };
  if (obs.tool) return { step: "kill-and-resume", reason: "its tool showed no CPU and no new output" };
  if (sinceProgress.some((h) => h.step === "nudge")) {
    if (!obs.killable)
      return {
        step: "escalate",
        reason: "it stalled again after a nudge, and boros knows no process of it to kill and resume",
      };
    return { step: "kill-and-resume", reason: "it stalled again after a nudge" };
  }
  return { step: "nudge", reason: "it showed no progress" };
}
