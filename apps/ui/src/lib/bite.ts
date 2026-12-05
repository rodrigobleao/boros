/**
 * What the board tells the user after "Bite this": nothing when the card started ("Next: …"), otherwise the heart's
 * reason, such as the cards it still waits for.
 */
export function biteNotice(reply: string): string | null {
  return reply.startsWith("Next:") ? null : reply;
}
