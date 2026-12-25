import { type DefectsInTrunk, defectIssueTextOf } from "@boros/application";
import type { Place, StreamId } from "@boros/kernel";
import { z } from "zod";
import { call, listOf, type Paging, type Reach } from "./rest.ts";

const PATH_OF_OWN_ACCOUNT = "/user";
const LINE_END = /\r?\n/;

const OpenedIssueSchema = z.object({ number: z.number().int().positive(), html_url: z.string() });

const ListedIssuesSchema = z.array(
  OpenedIssueSchema.extend({
    body: z.string().nullish(),
    user: z.object({ login: z.string() }).nullable(),
  }),
);

const AccountSchema = z.object({ login: z.string() });

export function defectMarkOf(stream: StreamId): string {
  return `<!-- boros:defect ${stream} -->`;
}

function placeOfIssue({ html_url, number }: z.infer<typeof OpenedIssueSchema>): Place {
  return { address: html_url, number };
}

async function loginOfOwnAccount(reach: Reach): Promise<string> {
  const read = AccountSchema.safeParse(await call(reach, "GET", PATH_OF_OWN_ACCOUNT));
  if (read.success) return read.data.login;
  throw new Error(`GitHub answered GET ${PATH_OF_OWN_ACCOUNT} with something that names no account.`);
}

async function findIssueOpenedBefore(
  reach: Reach & Paging,
  path: string,
  mark: string,
): Promise<Place | undefined> {
  const newestFirst = { state: "all", sort: "created", direction: "desc" };
  const listed = await listOf(reach, path, newestFirst, ListedIssuesSchema);
  const marked = listed.filter(({ body }) => body?.split(LINE_END).includes(mark));
  if (marked.length === 0) return undefined;
  const login = await loginOfOwnAccount(reach);
  const own = marked.find(({ user }) => user?.login === login);
  return own && placeOfIssue(own);
}

export async function openDefectIssueOnce(
  reach: Reach & Paging,
  repository: string,
  defects: DefectsInTrunk,
): Promise<Place> {
  const path = `/repos/${repository}/issues`;
  const mark = defectMarkOf(defects.stream);
  const openedBefore = await findIssueOpenedBefore(reach, path, mark);
  if (openedBefore !== undefined) return openedBefore;
  const { title, body } = defectIssueTextOf(defects);
  const written = JSON.stringify({ title, body: `${body}\n\n${mark}` });
  const opened = OpenedIssueSchema.safeParse(await call(reach, "POST", path, written));
  if (opened.success) return placeOfIssue(opened.data);
  throw new Error(`GitHub answered POST ${path} with something that is not the issue it was asked to open.`);
}
