import { type Application, keepOpenTroubles } from "@boros/application";
import { acquireInstanceLock, type Holder } from "../installation/instance-lock.ts";
import { sayOnErrorOutput } from "../shared/troubles.ts";

export type DataFolderAtWork = { readonly holder: Holder; readonly giveBack: () => Promise<void> };

export async function takeDataFolderToWork(
  app: Pick<Application, "store" | "clock" | "troubles">,
  dataDir: string,
): Promise<DataFolderAtWork> {
  const lock = await acquireInstanceLock(dataDir);
  try {
    const keeping = await keepOpenTroubles(app, sayOnErrorOutput);
    return {
      holder: lock.holder,
      giveBack: async () => {
        await keeping.endAfterLastWrite();
        lock.release();
      },
    };
  } catch (failure) {
    lock.release();
    throw failure;
  }
}
