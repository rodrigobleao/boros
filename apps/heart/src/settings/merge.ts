type Json = unknown;

function isPlainObject(v: Json): v is Record<string, Json> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Deep merge: objects merge key by key, arrays and scalars are replaced. */
export function deepMerge<T>(base: T, override: Json): T {
  if (override === undefined) return base;
  if (!isPlainObject(base) || !isPlainObject(override)) return override as T;
  const out: Record<string, Json> = { ...base };
  for (const [k, v] of Object.entries(override)) {
    out[k] = k in base ? deepMerge(base[k], v) : v;
  }
  return out as T;
}

/** The minimal override that turns `base` into `target` (only changed leaves; arrays compared whole). */
export function diffOverride(base: Json, target: Json): Json {
  if (isPlainObject(base) && isPlainObject(target)) {
    const out: Record<string, Json> = {};
    for (const [k, v] of Object.entries(target)) {
      const d = diffOverride(base[k], v);
      if (d !== undefined) out[k] = d;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  return JSON.stringify(base) === JSON.stringify(target) ? undefined : target;
}

/** Flatten to dotted paths for the change log: { "feast.stopAtUsage": 0.9 }. */
export function flatten(value: Json, prefix = "", out: Record<string, Json> = {}): Record<string, Json> {
  if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  } else {
    out[prefix] = value;
  }
  return out;
}
