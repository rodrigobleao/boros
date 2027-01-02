import { ForgeGaveNoAnswer } from "@boros/application";
import { SecretNotInTime } from "../shared/token.ts";

// why: a wait that read for ever would hide a silent GitHub from boros, which slows its reads and tells of it; held by "ends at the 20th failed read in a row, with the error of that read"
const MAX_FAILED_LISTINGS_IN_A_ROW = 20;

function isListingToBeReadAgain(failure: unknown): boolean {
  return failure instanceof ForgeGaveNoAnswer || failure instanceof SecretNotInTime;
}

export class FailedListingsInARow {
  private count = 0;

  async readListingUnlessUnanswered<Listing>(read: () => Promise<Listing>): Promise<Listing | undefined> {
    try {
      const listing = await read();
      this.count = 0;
      return listing;
    } catch (failure) {
      this.count += 1;
      if (!isListingToBeReadAgain(failure) || this.count >= MAX_FAILED_LISTINGS_IN_A_ROW) throw failure;
      return undefined;
    }
  }
}
