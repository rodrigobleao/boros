/**
 * Why the runtime gives up a fetch that took too long: the words of the reason that it aborts the
 * fetch with. A test takes them from the runtime, so that an upgrade that rewords them changes no test.
 */
export async function timedOut(): Promise<string> {
  const signal = AbortSignal.timeout(1);
  await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
  return String(Reflect.get(Object(signal.reason), "message"));
}

/** What a piece of work that failed says, or nothing when it did not fail. */
export async function saidBy(work: Promise<unknown>): Promise<string> {
  return work.then(
    () => "",
    (thrown: unknown) => (thrown instanceof Error ? thrown.message : ""),
  );
}
