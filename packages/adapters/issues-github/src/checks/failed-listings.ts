import { CallRefused, NoReadableAnswer } from "../shared/rest.ts";
import { SecretNotInTime } from "../shared/token.ts";

// why: a GitHub that never answers again would hold the stream that waits for ever; held by "ends at the 20th failed read in a row, with the error of that read"
const MAX_FAILED_LISTINGS_IN_A_ROW = 20;

const FIRST_STATUS_OF_SERVER_FAILURE = 500;

function isListingToBeReadAgain(failure: unknown): boolean {
  if (failure instanceof CallRefused) return failure.status >= FIRST_STATUS_OF_SERVER_FAILURE;
  return failure instanceof NoReadableAnswer || failure instanceof SecretNotInTime;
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
