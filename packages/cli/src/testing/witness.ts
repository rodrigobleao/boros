import { RecordedTroubles } from "@boros/application/testing";
import { atAPace } from "../shared/readings.ts";

/** How many rounds the witness waits for: the first comes at once, so the later ones are those that count. */
const WITNESS_ROUNDS = 3;

/**
 * Waits, with the `until` of the test, for a pace of `everyMs` started now to come round a few
 * times. A pace of boros that was due no later than that one, and that closing had left going,
 * has come round by then too: a test that sees nothing new after this knows that none was left.
 * On a loaded machine the witness may end before such a pace shows itself, so the test then passes
 * when it should not; it never fails a boros that is right.
 */
export async function afterAPaceOf(
  everyMs: number,
  until: (holds: () => boolean) => Promise<void>,
): Promise<void> {
  let rounds = 0;
  const once = async (): Promise<number> => {
    rounds += 1;
    return 0;
  };
  const witness = atAPace(new RecordedTroubles(), "the witness", once, { everyMs, onOpened: () => {} });
  try {
    await until(() => rounds >= WITNESS_ROUNDS);
  } finally {
    await witness.stop();
  }
}
