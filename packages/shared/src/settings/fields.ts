import { z } from "zod";

/**
 * Field schemas several settings sections use. Not re-exported from the package: each section imports what it needs.
 */

export const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM");
export const ratio = z.number().min(0).max(1);

export const aiId = z.string().regex(/^[a-z0-9][a-z0-9._-]*$/, "lower-case id: letters, digits, . _ -");

export const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "environment variable name");

/** An HTTPS base URL with no credentials, query or fragment: the only place an API key is ever sent. */
export const httpsBase = z
  .string()
  .trim()
  .regex(
    /^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~!$&'()*+,;=:%/-]*)?$/,
    "an https:// base URL without credentials, query or fragment",
  );

/** The tool name becomes a folder name: no separators and no leading dot. */
export const toolName = z.string().regex(/^[a-z0-9][a-z0-9_-]*$/, "tool name");
