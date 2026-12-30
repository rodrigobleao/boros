import { z } from "zod";

export const LINE_THAT_OPENS_REFUSED_LINES = "The mutation gate refused these lines of the change:";

export const WORDS_OF_EXCUSE_WITHOUT_KIND =
  "says that no test can see it go wrong, and names no kind of line";

export const WORDS_OF_EXCUSE_BEYOND_LIMIT = "is one of too many lines that say no test can see them go wrong";

export const WORDS_OF_LINES_LEFT_OUT = "left out of the list below for want of room";

export const VARIABLE_OF_WRONG_CHANGES = "BOROS_WRONG_CHANGES";

const LineRefusedBeforeSchema = z.strictObject({
  path: z.string().min(1),
  line: z.int().min(1),
  wrong: z.string().min(1),
});
export type LineRefusedBefore = z.infer<typeof LineRefusedBeforeSchema>;

export const WrongChangesToTryAgainSchema = z.strictObject({
  refusedLines: z.array(LineRefusedBeforeSchema).min(1),
  changedPaths: z.array(z.string()),
});
export type WrongChangesToTryAgain = z.infer<typeof WrongChangesToTryAgainSchema>;
