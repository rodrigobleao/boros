import { clipTo, replaceLinesThatHoldKeys } from "@boros/application";
import { z } from "zod";
import { PAGE_SIZE } from "../constants.ts";
import { attempt, type Reach } from "../shared/rest.ts";
import { TIME_LIMIT_WORDS } from "./log-tail.ts";

export const MAX_ANNOTATION_CHARS = 300;

const AnsweredAnnotationsSchema = z.object({
  body: z.array(z.object({ message: z.string().nullish() })),
});

export async function fetchAnnotationNamingTimeLimit(
  reach: Reach,
  repository: string,
  checkRun: number,
): Promise<string | undefined> {
  const path = `/repos/${repository}/check-runs/${checkRun}/annotations?per_page=${PAGE_SIZE}`;
  const read = AnsweredAnnotationsSchema.safeParse(await attempt(reach, "GET", path));
  const messages = (read.data?.body ?? []).map((annotation) => annotation.message ?? "");
  const naming = messages.find((message) => message.includes(TIME_LIMIT_WORDS));
  return naming === undefined ? undefined : clipTo(replaceLinesThatHoldKeys(naming), MAX_ANNOTATION_CHARS);
}
