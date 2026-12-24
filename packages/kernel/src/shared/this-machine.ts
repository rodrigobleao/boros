/** The name that means this machine, compared without regard to case. */
const LOOPBACK_NAME = "localhost";

/** The IPv6 address of this machine, alone and in the brackets an address with a port puts it in. */
const LOOPBACK_IPV6: readonly string[] = ["::1", "[::1]"];

/** A part of an IPv4 address, from 0 to 255, written without a leading zero that some readers take as octal. */
const OCTET = "(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])";

/** An IPv4 address of this machine: any of 127.0.0.0/8. */
const LOOPBACK_IPV4 = new RegExp(`^127\\.${OCTET}\\.${OCTET}\\.${OCTET}$`);

/**
 * Whether a host, as it is written in an address to listen on or in a request, names this machine:
 * `localhost`, an IPv4 address in 127.0.0.0/8, or ::1. A name is never looked up, so a name that
 * would resolve to this machine is not it.
 */
export function isThisMachine(host: string): boolean {
  const lower = host.toLowerCase();
  return lower === LOOPBACK_NAME || LOOPBACK_IPV6.includes(lower) || LOOPBACK_IPV4.test(lower);
}
