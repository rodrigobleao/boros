import { PlaceSchema } from "@boros/kernel";
import { z } from "zod";
import { MIN_QUOTE_CHARS, oneLine } from "../shared/text.ts";

// why: a quote of a page is found only in the text that holds it, and a report with every fetch at this size is still a file read at once; held by "takes a fetched text as long as its limit, and refuses one longer"
export const MAX_FETCHED_TEXT_CHARS = 20_000;

// why: four times the fetches of the deepest research planned, and few enough that a report with each at its largest text is still a file read at once; held by "takes as many fetches as its limit, and refuses one more"
export const MAX_FETCHES = 50;

export const WebAddressSchema = PlaceSchema.unwrap().shape.address;

const FetchSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("answered"),
    address: WebAddressSchema,
    text: z.string().max(MAX_FETCHED_TEXT_CHARS),
  }),
  z.object({ status: z.literal("unanswered"), address: WebAddressSchema }),
]);
export type Fetch = z.infer<typeof FetchSchema>;

export const FetchesSchema = z.array(FetchSchema).max(MAX_FETCHES);

export type FetchAsSeen =
  | { readonly status: "answered"; readonly address: string; readonly text: string }
  | { readonly status: "unanswered"; readonly address: string };

function isFetchOfWebAddress(fetch: FetchAsSeen): boolean {
  return WebAddressSchema.safeParse(fetch.address).success;
}

function cutFetchedTextToLimit(fetch: FetchAsSeen): Fetch {
  switch (fetch.status) {
    case "answered":
      return {
        status: "answered",
        address: fetch.address,
        text: fetch.text.slice(0, MAX_FETCHED_TEXT_CHARS),
      };
    case "unanswered":
      return { status: "unanswered", address: fetch.address };
  }
}

export function fitFetchesToReport(fetches: readonly FetchAsSeen[]): Fetch[] {
  return fetches.filter(isFetchOfWebAddress).slice(0, MAX_FETCHES).map(cutFetchedTextToLimit);
}

export type WordsOfPage = { readonly address: string; readonly quote: string };

export function isQuoteInAnsweredFetch({ address, quote }: WordsOfPage, fetches: readonly Fetch[]): boolean {
  if (quote.length < MIN_QUOTE_CHARS) return false;
  return fetches.some(
    (fetch) =>
      fetch.status === "answered" && fetch.address === address && oneLine(fetch.text).includes(quote),
  );
}
