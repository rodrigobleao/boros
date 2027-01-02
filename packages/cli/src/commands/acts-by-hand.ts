import { recordActByHand, type ServiceChangeByHand, type StopByHand, saidBy } from "@boros/application";
import type { HandedToCommand } from "./command-table.ts";

type HandedToRecord = {
  readonly parts: Pick<HandedToCommand["parts"], "openStoreIn">;
  readonly complain: HandedToCommand["complain"];
};

export async function recordActByHandIn(
  dataDir: string,
  act: StopByHand | ServiceChangeByHand,
  { parts, complain }: HandedToRecord,
): Promise<void> {
  try {
    const store = parts.openStoreIn(dataDir);
    try {
      await recordActByHand({ store }, act);
    } finally {
      await store.close();
    }
  } catch (failure) {
    complain(`what this command did was not recorded in ${dataDir}: ${saidBy(failure)}`);
  }
}
