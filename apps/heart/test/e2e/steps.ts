/** Longer than `eventually`, so a wait reports what it was waiting for before its step gives up. */
const STEP_TIMEOUT_MS = 45_000;
const WAIT_TIMEOUT_MS = 30_000;

/** One step of the path. Whatever goes wrong in it, a hang included, fails the test naming the step. */
export async function step<T>(name: string, run: () => Promise<T>, timeoutMs = STEP_TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs);
  });
  try {
    return await Promise.race([run(), expired]);
  } catch (cause) {
    const why = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`e2e step "${name}" failed: ${why}`, { cause });
  } finally {
    clearTimeout(timer);
  }
}

/** Polls until `probe` returns a value. Real git runs underneath, so there is no fixed delay to rely on. */
export async function eventually<T>(
  what: string,
  probe: () => Promise<T | undefined>,
  timeoutMs = WAIT_TIMEOUT_MS,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = await probe();
    if (found !== undefined) return found;
    if (Date.now() > deadline) throw new Error(`gave up waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
