import { useState } from "react";
import { api } from "../lib/api";
import { requestMajor } from "../lib/release";

/** The user's major release (HEART-110): a button that asks first, then Face ID through the heart. */
export function ReleaseMajor() {
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function onClick() {
    setBusy(true);
    try {
      const r = await requestMajor({
        confirm: (q) => window.confirm(q),
        post: (path) => api<{ reply: string }>("POST", path),
      });
      if (r) setResult(r);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="py-3">
      <p className="mb-2 text-sm text-muted">
        Releases are numbered MAJOR.STABLE.DAILY: boros bumps the last number every day and promotes a proven
        release to the next stable one. Only you move the major number.
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={() => void onClick()}
        className="rounded-lg bg-accent px-3 py-1 text-on-accent disabled:opacity-50"
      >
        Release major
      </button>
      {result && (
        <p role="status" className={`mt-2 text-sm ${result.ok ? "text-muted" : "text-warning"}`}>
          {result.text}
        </p>
      )}
    </div>
  );
}
