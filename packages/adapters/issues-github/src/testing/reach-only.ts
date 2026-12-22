/**
 * Makes sure that the process of a test asks nothing of any address but the ones it is given: a
 * call to another fails, and reaches nobody. A test of the wiring uses it, so that wiring that is
 * wrong fails the test and never asks the real GitHub. Answers the way to undo it.
 */
export function reachOnly(...addresses: readonly string[]): () => void {
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const asked = input instanceof Request ? input.url : String(input);
    const allowed = addresses.some((address) => asked === address || asked.startsWith(`${address}/`));
    if (!allowed) return Promise.reject(new Error(`A test asked ${asked}, which is no server of the test.`));
    return real(input, init);
  };
  return () => {
    globalThis.fetch = real;
  };
}
