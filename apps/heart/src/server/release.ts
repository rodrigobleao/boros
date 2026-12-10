import type { Context, Hono } from "hono";

export interface ReleaseRoutesDeps {
  heart: {
    /** The user's command for the next major release; resolves with what the user is told. */
    requestMajorRelease(): Promise<string>;
  };
  /** Whether the app's session confirmed with Face ID / Touch ID. */
  elevated: (c: Context) => boolean;
}

/**
 * The major release, only on the user's command (HEART-110, ADR 0060): `boros release major` from this Mac (the CLI
 * token), or the button in Settings, which asks for Face ID. Nothing else moves the major number.
 */
export function releaseRoutes(app: Hono, d: ReleaseRoutesDeps): void {
  const major = async (c: Context) => {
    try {
      return c.json({ reply: await d.heart.requestMajorRelease() });
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 409);
    }
  };
  app.post("/api/cli/release/major", major);
  app.post("/api/release/major", async (c) => {
    // Checked before anything is read or recorded.
    if (!d.elevated(c)) return c.json({ error: "confirm with Face ID / Touch ID", elevation: true }, 403);
    return major(c);
  });
}
