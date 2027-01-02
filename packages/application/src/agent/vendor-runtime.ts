import type { RunReport, RunRequest } from "./run-contract.ts";

export type SaySession = (session: string) => void;

/**
 * What a vendor of agents has to offer boros, or the script that stands in for one: it carries out
 * one run in its workspace, and can be told to stop. It works inside the process of the run and
 * remembers nothing. Starting that process, and finding a run that already started, is the part of
 * whatever stands behind `AgentRuntime`.
 */
export interface VendorRuntime {
  /**
   * Carries out the run, and answers when it ends. `stop` fires when the run passed its time limit
   * or was told to stop: the run then ends soon, as one that failed, and still says what it consumed.
   */
  start(request: RunRequest, stop: AbortSignal, saySession: SaySession): Promise<RunReport>;
}
