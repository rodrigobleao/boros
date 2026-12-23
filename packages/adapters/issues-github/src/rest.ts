import { z } from "zod";

/** How boros names itself to GitHub, which answers no program that gives no name. */
const USER_AGENT = "boros";

/** The form of the answers that is asked for, and the version of the API that these calls were written for. */
const MEDIA_TYPE = "application/vnd.github+json";
const API_VERSION = "2022-11-28";

/** What stands in an error where the secret was, should anything ever say the secret back. */
const HIDDEN = "[the secret]";

/** How much is repeated of what GitHub said when it refused a call: a sentence, never a page. */
const MAX_SAID_CHARS = 200;

/** What a call needs: where GitHub is, the secret that opens it, and how long an answer may take. */
export type Reach = {
  readonly api: string;
  readonly token: string;
  readonly timeoutMs: number;
};

/** How a list is read: so many entries at a time, and so many times at most. */
export type Paging = {
  readonly pageSize: number;
  readonly maxPages: number;
};

export type Method = "GET" | "POST" | "PATCH";

const RefusalSchema = z.object({ message: z.string() });

/** An error that says what went wrong and never the secret, whatever the text it is made from holds. */
function failure(reach: Reach, text: string): Error {
  return new Error(text.replaceAll(reach.token, HIDDEN));
}

/** What GitHub said of a call that it refused, on one line, when it said anything that can be read. */
async function saidBy(response: Response): Promise<string> {
  const refusal = RefusalSchema.safeParse(await response.json().catch(() => undefined));
  if (!refusal.success) return "";
  return `: ${refusal.data.message.replaceAll(/\s+/g, " ").trim().slice(0, MAX_SAID_CHARS)}`;
}

/** Why a call got no answer, in the words of what failed underneath when it left any. */
function reasonOf(thrown: unknown): string {
  const deeper: unknown = Reflect.get(Object(thrown), "cause");
  return String(Reflect.get(Object(deeper ?? thrown), "message"));
}

/** What every call says of itself: who asks, with which secret, and in which form it wants the answer. */
export function headersOf(reach: Reach): Record<string, string> {
  return {
    accept: MEDIA_TYPE,
    authorization: `Bearer ${reach.token}`,
    "content-type": "application/json",
    "user-agent": USER_AGENT,
    "x-github-api-version": API_VERSION,
  };
}

/**
 * One call to the REST API of GitHub, and what it answered. The secret goes in a header, to the
 * address that was given and to no address that an answer points to. A call that gets no good
 * answer is an error that says which call it was, and what GitHub said of it.
 */
export async function call(reach: Reach, method: Method, path: string, body?: string): Promise<unknown> {
  const asked = `${method} ${path}`;
  const response = await fetch(`${reach.api}${path}`, {
    method,
    headers: headersOf(reach),
    body: body ?? null,
    redirect: "error",
    signal: AbortSignal.timeout(reach.timeoutMs),
  }).catch((thrown: unknown) => {
    throw failure(reach, `GitHub gave no answer to ${asked}: ${reasonOf(thrown)}`);
  });
  if (!response.ok) {
    throw failure(reach, `GitHub answered ${response.status} to ${asked}${await saidBy(response)}`);
  }
  return response.json().catch(() => undefined);
}

/**
 * Reads a list of GitHub from its first page on, until a page comes back short or the most pages
 * were read. The pages are asked for by their number, never by an address that an answer gave.
 */
export async function listOf<Item>(
  reach: Reach & Paging,
  path: string,
  filters: Readonly<Record<string, string>>,
  schema: z.ZodType<Item[]>,
): Promise<Item[]> {
  const all: Item[] = [];
  for (let page = 1; page <= reach.maxPages; page += 1) {
    const query = new URLSearchParams({ ...filters, per_page: String(reach.pageSize), page: String(page) });
    const read = schema.safeParse(await call(reach, "GET", `${path}?${query}`));
    if (!read.success)
      throw new Error(`GitHub answered GET ${path} with something that is not the list it was asked for.`);
    all.push(...read.data);
    if (read.data.length < reach.pageSize) break;
  }
  return all;
}
