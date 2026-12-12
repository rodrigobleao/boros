import { z } from "zod";

/**
 * `supervision`: the supervision layer (HEART-107, HEART-122: fangs, chews and judges). How long an agent attempt may
 * show no progress before its ladder steps in (nudge, then kill-and-resume, then escalate), and how long an attempt
 * may work before it is asked to wrap up. 0 turns a limit off. Waiting for quota, the network or the user never counts.
 */
export const supervisionSection = z
  .object({
    /** Minutes without an agent event (working or waiting for the model) before an attempt is stalled. */
    stallMinutes: z.number().min(0),
    /** Minutes a running tool may show no CPU and no new output before the attempt is stalled. */
    toolStallMinutes: z.number().min(0),
    /** Minutes of active work after which an attempt resumes with a wrap-up; a second cap escalates. */
    attemptCapMinutes: z.number().min(0),
  })
  .default({ stallMinutes: 20, toolStallMinutes: 15, attemptCapMinutes: 240 });
