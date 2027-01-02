import { describeVendorRuntime, runRequest } from "@boros/application/testing";
import { ScriptedRuntime } from "../scripted-runtime.ts";

const WAIT_OUTLIVING_TEST_TIME_LIMIT_MS = 60_000;

const scriptOf = (actions: readonly object[]) => ({
  runtime: new ScriptedRuntime(),
  request: runRequest({ path: "/no-folder-is-needed", instructions: JSON.stringify({ actions }) }),
});

describeVendorRuntime("the scripted runtime", {
  answered: () => scriptOf([]),
  lasting: () => scriptOf([{ kind: "wait", ms: WAIT_OUTLIVING_TEST_TIME_LIMIT_MS }]),
  order: () => new AbortController(),
  idOfSession: (session) => session,
});
