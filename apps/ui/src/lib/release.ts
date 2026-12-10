/** The question the Settings button asks before the user's major release (HEART-110). */
export const MAJOR_QUESTION =
  "Release the next major version of boros? Only you can move the major number: boros releases it once main is green, and the digest records it.";

export interface MajorDeps {
  /** Asks the user; false cancels. */
  confirm: (question: string) => boolean;
  /** Calls the heart (`api` in the app): it asks for Face ID when the session is not confirmed. */
  post: (path: string) => Promise<{ reply: string }>;
}

/**
 * The user's major release from the app: asked first, then sent to the heart, which needs Face ID. Resolves with what
 * to show: the heart's reply, its error, or null when the user cancelled.
 */
export async function requestMajor(d: MajorDeps): Promise<{ ok: boolean; text: string } | null> {
  if (!d.confirm(MAJOR_QUESTION)) return null;
  try {
    return { ok: true, text: (await d.post("/api/release/major")).reply };
  } catch (e) {
    return { ok: false, text: e instanceof Error ? e.message : String(e) };
  }
}
