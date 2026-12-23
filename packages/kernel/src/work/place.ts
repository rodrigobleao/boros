import { z } from "zod";

/** The longest address that the log keeps. The page of a pull request or of an issue has a far shorter one. */
export const MAX_WEB_ADDRESS_CHARS = 2_000;

/** How an address of the web starts. Nothing else is kept: a card links to it, and a link of another kind may run a program. */
const WEB_PROTOCOL = /^https?$/;

/**
 * A place outside boros where something of a stream is seen, such as the page of its pull request
 * or of the issue that asked for it: its address on the web, as whoever keeps the place gave it,
 * and the number it has there when it has one. The kernel carries it, and only tells one address
 * from another.
 */
export const PlaceSchema = z
  .object({
    address: z.url({ protocol: WEB_PROTOCOL }).max(MAX_WEB_ADDRESS_CHARS),
    number: z.number().int().positive().optional(),
  })
  .readonly();
export type Place = z.infer<typeof PlaceSchema>;
