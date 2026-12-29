import { expect, it } from "vitest";
import { waitUnlessStopped } from "../serve-on-trial.ts";

const LONGER_THAN_ANY_TEST_MS = 600_000;

it("the wait between two looks at a version ends as soon as the looks are stopped", async () => {
  const stop = new AbortController();
  const waiting = waitUnlessStopped(LONGER_THAN_ANY_TEST_MS, stop.signal);

  stop.abort();

  await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
  await waitUnlessStopped(1, new AbortController().signal);
});
