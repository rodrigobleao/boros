/** kv key of the user's language (a BCP 47 tag) when it was set explicitly; it wins over the machine's locale. */
export const NARRATOR_LANGUAGE_KEY = "narrator.language";

/** A language tag from a locale such as `pt_BR.UTF-8` or `en-US`; null for `C`, `POSIX` or anything else. */
export function tagOf(locale: string | undefined): string | null {
  const m = /^([a-z]{2,3})(?:[_-]([A-Za-z]{2}))?(?:[.@].*)?$/.exec(locale?.trim() ?? "");
  if (!m?.[1]) return null;
  return m[2] ? `${m[1]}-${m[2].toUpperCase()}` : m[1];
}

/**
 * The language narrations are written in: the one set in kv, else the machine's locale (`LC_ALL`, `LC_MESSAGES`,
 * `LANG`), else English.
 */
export function narrationLanguage(
  kvGet: (key: string) => string | null,
  env: Record<string, string | undefined> = process.env,
): string {
  const set = tagOf(kvGet(NARRATOR_LANGUAGE_KEY) ?? undefined);
  if (set) return set;
  for (const name of ["LC_ALL", "LC_MESSAGES", "LANG"]) {
    const tag = tagOf(env[name]);
    if (tag) return tag;
  }
  return "en";
}

/** English is the template's own language: the writing role is not asked for it. */
export const isEnglish = (language: string): boolean => /^en(-|$)/i.test(language);
