import { z } from "zod";

/** A variable is a name as a shell accepts it. */
export const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The schemes that reach a webhook. Any other is no address to send a notice to. */
const WEB_SCHEME = /^https?$/;

/** The scheme of an encrypted connection. */
const ENCRYPTED_SCHEME = /^https$/;

/**
 * The hosts that are this machine, as an address names them once it is read: its name, an IPv4
 * address of the network 127.0.0.0/8, and its IPv6 address.
 */
const THIS_MACHINE_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/;

const EncryptedAddressSchema = z.url({ protocol: ENCRYPTED_SCHEME });
const ThisMachineAddressSchema = z.url({ hostname: THIS_MACHINE_HOST });

function isNoticeAddressPrivate(url: string): boolean {
  return EncryptedAddressSchema.safeParse(url).success || ThisMachineAddressSchema.safeParse(url).success;
}

/**
 * Where to tell that a stream of the project is over. `format` says what the address takes:
 * `boros`, the default, is the notice as a JSON document; `chat` is a message of one field of
 * text, as the incoming webhooks of chat tools take, that ends with the id of the notice.
 * `secretVariable` names a variable of the environment of boros whose value signs each notice,
 * whatever its form. The secret itself is never written here. A notice carries its signature and
 * what it tells, so it goes over an encrypted connection unless the address is this machine.
 */
export const NoticesSchema = z.strictObject({
  url: z.url({ protocol: WEB_SCHEME, abort: true }).refine(isNoticeAddressPrivate, {
    message: "The address of the notices uses https, unless it is this machine.",
  }),
  secretVariable: z.string().regex(VARIABLE_NAME).optional(),
  format: z.enum(["boros", "chat"]).default("boros"),
});
