import { ForgeGaveNoAnswer } from "@boros/application";
import { MARK_OF_PRINTED_KEY, PRINTED_KEY } from "@boros/application/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { API, REACH } from "../../testing/log-reading.ts";
import { fetchAnnotationNamingTimeLimit, MAX_ANNOTATION_CHARS } from "../annotations.ts";

afterEach(() => vi.unstubAllGlobals());

const TIME_LIMIT = "The job has exceeded the maximum execution time of 10m0s";
const LOOKS_LIKE_IT = "The upload exceeded the maximum size.";

const annotationRead = () => fetchAnnotationNamingTimeLimit(REACH, "shop/books", 7);

function answerWithAnnotations(...annotations: readonly unknown[]): void {
  vi.stubGlobal("fetch", async () => Response.json(annotations));
}

describe("the annotation of a check run that names the time limit", () => {
  it("is asked of the API alone, with the secret, for the most entries of one page", async () => {
    const asked: { address: string; init: RequestInit | undefined }[] = [];
    vi.stubGlobal("fetch", async (address: unknown, init?: RequestInit) => {
      asked.push({ address: String(address), init });
      return Response.json([{ message: TIME_LIMIT }]);
    });

    expect(await annotationRead()).toBe(TIME_LIMIT);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.address).toBe(`${API}/repos/shop/books/check-runs/7/annotations?per_page=100`);
    expect(asked[0]?.init).toMatchObject({
      method: "GET",
      redirect: "manual",
      headers: { authorization: `Bearer ${REACH.token}` },
    });
  });

  it("is found after others that only look like it, and after one with no message", async () => {
    answerWithAnnotations({ message: null }, {}, { message: LOOKS_LIKE_IT }, { message: TIME_LIMIT });
    expect(await annotationRead()).toBe(TIME_LIMIT);
  });

  it("is nothing when no annotation names it", async () => {
    answerWithAnnotations({ message: LOOKS_LIKE_IT }, { message: "Its execution time was not told." });
    expect(await annotationRead()).toBeUndefined();
    answerWithAnnotations();
    expect(await annotationRead()).toBeUndefined();
  });

  it.each([MAX_ANNOTATION_CHARS - 1, MAX_ANNOTATION_CHARS])(
    "is whole when its message has %i characters",
    async (length) => {
      const message = TIME_LIMIT.padEnd(length, ".");
      answerWithAnnotations({ message });
      expect(await annotationRead()).toBe(message);
    },
  );

  it("is cut, with a mark, when its message is longer than a detail has room for", async () => {
    answerWithAnnotations({ message: TIME_LIMIT.padEnd(MAX_ANNOTATION_CHARS + 1, ".") });
    const read = await annotationRead();
    expect(read).toHaveLength(MAX_ANNOTATION_CHARS);
    expect(read).toBe(`${TIME_LIMIT.padEnd(MAX_ANNOTATION_CHARS - " [cut]".length, ".")} [cut]`);
  });

  it.each([
    { answer: "a refusal of 403", respond: () => Response.json({ message: TIME_LIMIT }, { status: 403 }) },
    { answer: "a refusal of 404", respond: () => Response.json([{ message: TIME_LIMIT }], { status: 404 }) },
    { answer: "an object", respond: () => Response.json({ message: TIME_LIMIT }) },
    { answer: "a list of texts", respond: () => Response.json([TIME_LIMIT]) },
  ])("is nothing when GitHub answers with $answer", async ({ respond }) => {
    vi.stubGlobal("fetch", async () => respond());
    expect(await annotationRead()).toBeUndefined();
  });

  it.each<{ how: string; respond: () => Response | Promise<Response> }>([
    { how: "nothing answers", respond: () => Promise.reject(new Error("no network")) },
    { how: "GitHub answers 502", respond: () => new Response(TIME_LIMIT, { status: 502 }) },
    { how: "GitHub answers 429", respond: () => Response.json([], { status: 429 }) },
    {
      how: "GitHub answers 403 for a limit",
      respond: () => Response.json({ message: "API rate limit exceeded" }, { status: 403 }),
    },
    { how: "the answer is a page that is no JSON", respond: () => new Response(TIME_LIMIT) },
  ])("is not known, and that is no answer that there is none, when $how", async ({ respond }) => {
    vi.stubGlobal("fetch", async () => respond());
    await expect(annotationRead()).rejects.toBeInstanceOf(ForgeGaveNoAnswer);
  });

  it("has a mark in place of a line that holds a key, wherever it is cut", async () => {
    answerWithAnnotations({ message: `${TIME_LIMIT}\n${PRINTED_KEY}` });
    expect(await annotationRead()).toBe(`${TIME_LIMIT}\n${MARK_OF_PRINTED_KEY}`);
    const far = ".".repeat(MAX_ANNOTATION_CHARS - TIME_LIMIT.length - 20);
    answerWithAnnotations({ message: `${TIME_LIMIT}\n${far} ${PRINTED_KEY}` });
    expect(await annotationRead()).toBe(`${TIME_LIMIT}\n${MARK_OF_PRINTED_KEY}`);
  });
});
