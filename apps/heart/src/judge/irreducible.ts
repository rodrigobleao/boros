/** What only the user may do or approve, whatever the judge thinks (brain/protocols/judge.md). */
export type IrreducibleKind = "credentials" | "payments" | "deleting data" | "publishing outside";

const PATTERNS: Array<[IrreducibleKind, RegExp]> = [
  [
    "credentials",
    /\b(provide|enter|supply|share|paste|rotate|revoke|generate|issue)\b[^?!\n]{0,40}\b(credentials?|api[ -]?keys?|access[ -]tokens?|passwords?|secrets?|private[ -]keys?|ssh[ -]keys?)\b/i,
  ],
  [
    "payments",
    /\b((make|authori[sz]e|approve|send|execute)\s+(a\s+|the\s+)?payments?|purchase|buy|subscribe to|upgrade to a paid|paid (plan|tier|subscription)|charge (the|a|my) (card|customer|account))\b/i,
  ],
  [
    "deleting data",
    /\b(delete|drop|truncate|wipe|purge|erase|destroy)\b[^?!\n]{0,40}\b(data|database|tables?|records|rows|buckets?|backups?|production|accounts|repository|repo|branches)\b|\bforce[ -]push\b|\brm -rf\b/i,
  ],
  [
    "publishing outside",
    /\b(publish|release|deploy|announce|tweet|post|e-?mail)\b[^?!\n]{0,40}\b(npm|pypi|crates\.io|registry|app store|play store|production|publicly|social media|twitter|mailing list|customers)\b/i,
  ],
];

/**
 * The kind of irreducible action a text asks for, or null. A safety net under the judge's own judgement: a match
 * always goes to the user, so it errs on the side of asking.
 */
export function irreducible(text: string): IrreducibleKind | null {
  for (const [kind, re] of PATTERNS) if (re.test(text)) return kind;
  return null;
}
