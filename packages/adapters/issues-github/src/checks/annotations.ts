import { clipTo, replaceLinesThatHoldKeys } from "@boros/application";
import { z } from "zod";
import { PAGE_SIZE } from "../constants.ts";
import { call, type Reach } from "../shared/rest.ts";
import { TIME_LIMIT_WORDS } from "./log-tail.ts";

export const MAX_ANNOTATION_CHARS = 300;

const AnnotationsSchema = z.array(z.object({ message: z.string().nullish() }));

export async function fetchAnnotationNamingTimeLimit(
  reach: Reach,
  repository: string,
  checkRun: number,
): Promise<string | undefined> {
  const path = `/repos/${repository}/check-runs/${checkRun}/annotations?per_page=${PAGE_SIZE}`;
  const read = AnnotationsSchema.safeParse(await call(reach, "GET", path).catch(() => undefined));
  const messages = (read.data ?? []).map((annotation) => annotation.message ?? "");
  const naming = messages.find((message) => message.includes(TIME_LIMIT_WORDS));
  return naming === undefined ? undefined : clipTo(replaceLinesThatHoldKeys(naming), MAX_ANNOTATION_CHARS);
}
