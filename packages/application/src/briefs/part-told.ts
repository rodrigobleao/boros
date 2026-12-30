import type { PartOfRequest } from "@boros/kernel";

const OTHER_PARTS_IN_TRUNK =
  "The other parts are other streams, and what they did is already in the trunk that this change stands on.";

const JUDGED_BY_ITS_STEPS =
  "Judge this change against its own steps, which are listed below. What the request asks and those steps do not is no finding";

const WHOLE_REQUEST_ASKED_TOO =
  "Then answer one more question: does the trunk together with this part do the whole request? Look for each thing that the request asks in the code as it is here, and not only in the diff. What of the request is still missing there is a finding.";

const WHOLE_REQUEST_WAS_ASKED =
  "The earlier review judged this change against its own steps, and asked too whether the trunk together with this part does the whole request. What it found missing of the request is a problem like the others that it found.";

const WHOLE_REQUEST_WAS_APPROVED =
  "The review that approved this change judged it against its own steps, and asked too whether the trunk together with this part does the whole request. That question is answered, and is not asked again.";

export type ReadingOfChange = {
  readonly after: "rejection" | "settled_clash" | undefined;
  readonly changedNothing: boolean;
};

export function isLastPart({ number, count }: PartOfRequest): boolean {
  return number === count;
}

function tellReviewerOfLastPart({ after, changedNothing }: ReadingOfChange): string {
  if (changedNothing) return OTHER_PARTS_IN_TRUNK;
  if (after === "rejection") return `${OTHER_PARTS_IN_TRUNK} ${WHOLE_REQUEST_WAS_ASKED}`;
  if (after === "settled_clash") return `${OTHER_PARTS_IN_TRUNK} ${WHOLE_REQUEST_WAS_APPROVED}`;
  return `${OTHER_PARTS_IN_TRUNK} ${JUDGED_BY_ITS_STEPS} by itself, since an earlier part may have done it. ${WHOLE_REQUEST_ASKED_TOO}`;
}

export function tellReviewerOfPart(part: PartOfRequest | undefined, reading: ReadingOfChange): string {
  if (part === undefined) return "";
  const place = `This change is part ${part.number} of ${part.count} of the request above`;
  if (isLastPart(part)) return `${place}, the last one. ${tellReviewerOfLastPart(reading)}`;
  return `${place}. The other parts are other streams. ${JUDGED_BY_ITS_STEPS}, also where you are told below to look at the request.`;
}
