const LAST_ALIVE = /last alive at \d{4}-\d\d-\d\dT[\d:.]+Z/g;
const TIME_RUN = /had run for (?:less than 1s|(?:\d+m )?\d+s)/g;

export const HOW_NOT_KNOWN = "boros does not know how its process ended";

export function hideTimesOfLoss(words: string): string {
  return words.replace(LAST_ALIVE, "last alive at <instant>").replace(TIME_RUN, "had run for <time>");
}

export function describeLossWithTimesHidden(
  run: string,
  stream: string,
  how: string,
  folder: string,
): string {
  const lost = `The run ${run} of the stream ${stream} was lost without a report, and is started again`;
  return `boros: ${lost}: ${how}, last alive at <instant>, had run for <time>. Its folder is ${folder}.\n`;
}
