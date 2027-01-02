import { ForgeGaveNoAnswer } from "@boros/application";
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
const START_OF_WORDS_SAID = ": ";

const FORBIDDEN_STATUS = 403;
const TOO_MANY_REQUESTS_STATUS = 429;
const FIRST_STATUS_OF_SERVER_FAILURE = 500;

const SECONDS_TO_WAIT_HEADER = "retry-after";
const REQUESTS_LEFT_HEADER = "x-ratelimit-remaining";
const WORDS_OF_RATE_LIMIT = /rate limit/i;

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

/** What GitHub says of a call that it refuses, and of each thing it found wrong with what it was sent. */
const RefusalSchema = z.object({ message: z.string(), errors: z.array(z.unknown()).optional() });
const DetailSchema = z.object({ message: z.string() });

export class CallRefused extends Error {
  // why: a status among its own fields would set a refusal apart from an error of the same words, which is how the callers are tested; held by "fails the question when it refuses the call"
  readonly #status: number;

  constructor(message: string, status: number) {
    super(message);
    this.#status = status;
  }

  get status(): number {
    return this.#status;
  }
}

/**
 * What GitHub made of a call that it answered: what it sent back, or the status of its refusal and
 * the error that says it, for whoever has to tell one refusal from another.
 */
export type Outcome =
  | { readonly kind: "answered"; readonly body: unknown }
  | { readonly kind: "refused"; readonly status: number; readonly failure: CallRefused };

type Refused = Extract<Outcome, { readonly kind: "refused" }>;

function hideSecretOfReach(reach: Reach, text: string): string {
  return text.replaceAll(reach.token, HIDDEN);
}

/**
 * What GitHub said of a call that it refused, on one line, when it said anything that can be read:
 * its message, and what it found wrong with what it was sent when it says that in words.
 */
export async function readWordsOfRefusal(response: Response): Promise<string> {
  const refusal = RefusalSchema.safeParse(await response.json().catch(() => undefined));
  if (!refusal.success) return "";
  const found = (refusal.data.errors ?? []).flatMap((each) => {
    const detail = DetailSchema.safeParse(each);
    return detail.success ? [detail.data.message] : [];
  });
  const said = [refusal.data.message, ...found].join(": ");
  return `${START_OF_WORDS_SAID}${said.replaceAll(/\s+/g, " ").trim()}`;
}

function isForLimitOfRequests({ headers }: Response, said: string): boolean {
  if (headers.has(SECONDS_TO_WAIT_HEADER) || headers.get(REQUESTS_LEFT_HEADER) === "0") return true;
  return WORDS_OF_RATE_LIMIT.test(said);
}

export function hasGitHubGivenNoAnswer(response: Response, said: string): boolean {
  const { status } = response;
  if (status === FORBIDDEN_STATUS) return isForLimitOfRequests(response, said);
  return status === TOO_MANY_REQUESTS_STATUS || status >= FIRST_STATUS_OF_SERVER_FAILURE;
}

/** What is said of why a call got no answer when nothing that failed said why. */
const NO_REASON = "what failed did not say why.";

const NOT_JSON = "it is no JSON.";

/** What a value that was thrown says, when it is an error that says something. */
function messageOfThrown(thrown: unknown): string | undefined {
  const message: unknown = Reflect.get(Object(thrown), "message");
  return typeof message === "string" && message !== "" ? message : undefined;
}

/** Why a call got no answer, in the words of what failed underneath when it left any, or else of what was thrown. */
function reasonOf(thrown: unknown): string {
  return messageOfThrown(Reflect.get(Object(thrown), "cause")) ?? messageOfThrown(thrown) ?? NO_REASON;
}

async function readBodyOfGoodAnswer(reach: Reach, asked: string, response: Response): Promise<unknown> {
  return response.json().catch((thrown: unknown) => {
    // why: the words of the parser quote a piece of the body, which may be a part of the secret that nothing would hide; held by "repeats nothing of a body that is no JSON, where a part of the secret may be"
    const reason = thrown instanceof SyntaxError ? NOT_JSON : reasonOf(thrown);
    const told = `GitHub answered ${response.status} to ${asked}, and the answer could not be read: ${reason}`;
    throw new ForgeGaveNoAnswer(hideSecretOfReach(reach, told));
  });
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

async function sendToGitHub(
  reach: Reach,
  asked: string,
  path: string,
  sent: Pick<RequestInit, "method" | "body">,
): Promise<Response | Refused> {
  const response = await fetch(`${reach.api}${path}`, {
    ...sent,
    headers: headersOf(reach),
    redirect: "manual",
    signal: AbortSignal.timeout(reach.timeoutMs),
  }).catch((thrown: unknown) => {
    const told = `GitHub gave no answer to ${asked}: ${reasonOf(thrown)}`;
    throw new ForgeGaveNoAnswer(hideSecretOfReach(reach, told));
  });
  if (response.ok) return response;
  const { status } = response;
  const said = await readWordsOfRefusal(response);
  const repeated = said.slice(0, START_OF_WORDS_SAID.length + MAX_SAID_CHARS);
  const told = hideSecretOfReach(reach, `GitHub answered ${status} to ${asked}${repeated}`);
  if (hasGitHubGivenNoAnswer(response, said)) throw new ForgeGaveNoAnswer(told);
  return { kind: "refused", status, failure: new CallRefused(told, status) };
}

/**
 * One call to the REST API of GitHub, and what GitHub made of it. The secret goes in a header, to
 * the address that was given and to no address that an answer points to. A call that GitHub does
 * not answer at all is an error that says which call it was. One that it refuses is answered as
 * a refusal, with the error that says which call it was and what GitHub said of it.
 */
export async function attempt(reach: Reach, method: Method, path: string, body?: string): Promise<Outcome> {
  const asked = `${method} ${path}`;
  const answer = await sendToGitHub(reach, asked, path, { method, body: body ?? null });
  if (!(answer instanceof Response)) return answer;
  return { kind: "answered", body: await readBodyOfGoodAnswer(reach, asked, answer) };
}

/** One call to the REST API of GitHub, and what it answered. A call that gets no good answer is an error. */
export async function call(reach: Reach, method: Method, path: string, body?: string): Promise<unknown> {
  const outcome = await attempt(reach, method, path, body);
  if (outcome.kind === "refused") throw outcome.failure;
  return outcome.body;
}

export async function attemptWithoutReadingAnswer(
  reach: Reach,
  method: Method,
  path: string,
  body?: string,
): Promise<{ readonly kind: "taken" } | Refused> {
  const answer = await sendToGitHub(reach, `${method} ${path}`, path, { method, body: body ?? null });
  if (!(answer instanceof Response)) return answer;
  // why: GitHub did the work once it gave a good status, and a body that was cut would have it done twice; held by "is done once GitHub gave a good status, when the body $what"
  await answer.body?.cancel().catch(() => undefined);
  return { kind: "taken" };
}

export async function callWithoutReadingAnswer(
  ...asked: Parameters<typeof attemptWithoutReadingAnswer>
): Promise<void> {
  const outcome = await attemptWithoutReadingAnswer(...asked);
  if (outcome.kind === "refused") throw outcome.failure;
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
  return (await readPagesOfList(reach, path, filters, schema)).items;
}

export async function readPagesOfList<Item>(
  reach: Reach & Paging,
  path: string,
  filters: Readonly<Record<string, string>>,
  schema: z.ZodType<Item[]>,
): Promise<{ readonly items: Item[]; readonly isWhole: boolean }> {
  const all: Item[] = [];
  for (let page = 1; page <= reach.maxPages; page += 1) {
    const query = new URLSearchParams({ ...filters, per_page: String(reach.pageSize), page: String(page) });
    const read = schema.safeParse(await call(reach, "GET", `${path}?${query}`));
    if (!read.success)
      throw new Error(`GitHub answered GET ${path} with something that is not the list it was asked for.`);
    all.push(...read.data);
    if (read.data.length < reach.pageSize) return { items: all, isWhole: true };
  }
  return { items: all, isWhole: false };
}
