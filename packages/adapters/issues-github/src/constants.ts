import { MS_PER_SECOND } from "@boros/kernel";

/** Where GitHub answers programs. The secret of a project goes there, and nowhere else. */
export const GITHUB_API = "https://api.github.com";

/** The host whose secret the credential program of a project is asked for, as git would ask it. */
export const GITHUB_HOST = "github.com";

/**
 * What starts the label by which an issue says up to which tier its change enters the trunk by
 * itself. The tier follows it: \`autonomy:T3\`. It is the word that the policy and a request use.
 */
export const AUTONOMY_LABEL = "autonomy:";

/** GitHub is given this long to answer one call. What the call was for is tried again later. */
export const CALL_TIMEOUT_MS = 10 * MS_PER_SECOND;

/** A credential program that says nothing in this long is waiting for a person, and nobody is there. */
export const CREDENTIAL_TIMEOUT_MS = 10 * MS_PER_SECOND;

/** The line that the mutation job of the workflow prints when the tool reaches no verdict on the change. */
export const COULD_NOT_TELL_LINE = "The mutation gate could tell nothing about this change.";

export const IMAGE_NOT_PULLED_LINE =
  "The image of the tests could not be pulled, so this check could tell nothing about this change.";

export const SCANNER_IMAGE_NOT_PULLED_LINE =
  "The image of the pattern scanner could not be pulled, so this check could tell nothing about this change.";

export const LINES_THAT_TELL_NOTHING = [
  COULD_NOT_TELL_LINE,
  IMAGE_NOT_PULLED_LINE,
  SCANNER_IMAGE_NOT_PULLED_LINE,
];

export const STANDS_ON_RUN_WORDS = "stands on run";

/** How many entries of a list GitHub is asked for at a time: the most it gives. */
export const PAGE_SIZE = 100;

/**
 * The most pages that are read of one list. The newest issues are read first, so the ones that a
 * long list leaves out are the oldest, which were read when they were new.
 */
export const MAX_PAGES = 10;

// why: GitHub lets an issue have 2,500 comments, and a list cut short would drop the newest, which often correct the text; held by "have comments that are read past the pages of any other list, and never in part"
export const MAX_PAGES_OF_COMMENTS = 26;
