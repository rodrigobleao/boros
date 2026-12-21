import { MS_PER_SECOND } from "@boros/kernel";

/** The file of a run folder that holds what was asked. The report is the result of the job. */
export const REQUEST_FILE = "request.json";

/** How long a runtime has to end a run after it was told to stop, before the run is ended for it. */
export const STOP_GRACE_MS = 15 * MS_PER_SECOND;
