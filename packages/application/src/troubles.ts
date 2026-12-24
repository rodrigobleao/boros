/**
 * Where boros says that something went wrong and stopped no work: a notice that nobody received,
 * a map that could not be made, a place where work is asked that could not be read. The work went
 * on, so no stream waits for it and no event tells of it, and without this port it would be known
 * nowhere. It is read by whoever runs boros. It takes this one kind of message: what went well,
 * and what boros is doing, are not said here.
 *
 * Whoever stands behind the port also keeps the troubles that are open, with `recordTelling`, so
 * that they outlive the process. A trouble is open from when it is told until its thing is told
 * again with nothing wrong, or until the days of the policy pass with no new telling of it.
 */
export interface Troubles {
  /**
   * Takes everything that is wrong right now with one thing, each trouble in words that stand by
   * themselves, and nothing when all is well with it again. The words never start with the name of
   * the program: whoever stands behind the port puts it there. `about` names the thing, the same way
   * every time: the map of a project, the work of this boros. It is told again at every pass,
   * whether or not anything changed, and whoever stands behind the port says each trouble once
   * for as long as it lasts, and again when it was over and came back. Telling never fails.
   */
  tell(about: string, wrong: readonly string[]): void;
}

/** What a failure said, whatever was thrown. */
export function saidBy(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}
