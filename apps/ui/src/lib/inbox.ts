import {
  type InboxPage,
  NOTIFICATION_KINDS,
  NOTIFICATION_STATES,
  type NotificationKind,
  type NotificationState,
} from "@boros/shared";

/** The Inbox's filters, as its address holds them. */
export interface InboxSearch {
  kind?: NotificationKind;
  state?: NotificationState;
  project?: string;
}

export type FilterKey = keyof InboxSearch;

const oneOf = <T extends string>(values: readonly T[], value: unknown): T | undefined =>
  values.find((v) => v === value);

/** Read the filters from the address, dropping anything that is not a filter value. */
export function parseInboxSearch(raw: Record<string, unknown>): InboxSearch {
  const kind = oneOf(NOTIFICATION_KINDS, raw.kind);
  const state = oneOf(NOTIFICATION_STATES, raw.state);
  const project =
    typeof raw.project === "string" && /^[a-z0-9][a-z0-9-]{0,99}$/.test(raw.project)
      ? raw.project
      : undefined;
  return { ...(kind && { kind }), ...(state && { state }), ...(project && { project }) };
}

/** Where the heart serves a page of the filtered Inbox. */
export function inboxPath(search: InboxSearch, before?: string): string {
  const query = new URLSearchParams({ ...search, ...(before && { before }) }).toString();
  return query ? `/api/inbox?${query}` : "/api/inbox";
}

/** The filters after pressing an option: pressing the pressed one, or "All", clears that filter. */
export function toggleFilter(search: InboxSearch, key: FilterKey, value: string | null): InboxSearch {
  const { [key]: current, ...rest } = search;
  return parseInboxSearch(value === null || value === current ? rest : { ...rest, [key]: value });
}

export interface FilterOption {
  /** null: "All". */
  value: string | null;
  label: string;
  /** Unknown until the first page arrives. */
  count: number | undefined;
  pressed: boolean;
}

export interface FilterGroup {
  key: FilterKey;
  label: string;
  options: FilterOption[];
}

const KIND_LABEL: Record<NotificationKind, string> = {
  needs_you: "Needs you",
  failures: "Failures",
  digest: "Digests",
  progress: "Progress",
  system: "System",
};
const STATE_LABEL: Record<NotificationState, string> = { unread: "Unread", read: "Read" };

/** The toolbar: one group per filter, each option with how many notifications picking it would list. */
export function filterGroups(search: InboxSearch, counts: InboxPage["counts"] | undefined): FilterGroup[] {
  const group = (key: FilterKey, label: string, values: Array<[string, string]>): FilterGroup => ({
    key,
    label,
    options: [[null, `All ${label.toLowerCase()}s`] as const, ...values].map(([value, text]) => ({
      value,
      label: text,
      count: counts ? (counts[key][value ?? "all"] ?? 0) : undefined,
      pressed: (search[key] ?? null) === value,
    })),
  });
  const projects = new Set(Object.keys(counts?.project ?? {}).filter((p) => p !== "all"));
  if (search.project) projects.add(search.project);
  return [
    group(
      "kind",
      "Kind",
      NOTIFICATION_KINDS.map((k) => [k, KIND_LABEL[k]]),
    ),
    group(
      "state",
      "State",
      NOTIFICATION_STATES.map((s) => [s, STATE_LABEL[s]]),
    ),
    group(
      "project",
      "Project",
      [...projects].sort().map((p) => [p, p]),
    ),
  ];
}

/** The toolbar's arrow keys (one tab stop): the button to move to, or null for any other key. */
export function toolbarMove(index: number, key: string, count: number): number | null {
  if (count === 0) return null;
  if (key === "ArrowRight") return (index + 1) % count;
  if (key === "ArrowLeft") return (index - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

export interface InboxPages {
  pages: InboxPage[];
  pageParams: unknown[];
}

/**
 * A loaded list after one of its notifications was read: updated in place, so the item stays where it is (and can
 * take focus back) until the list is fetched again. The same object when the notification is not unread in it.
 */
export function markReadInPages(data: InboxPages, id: string, search: InboxSearch): InboxPages {
  const item = data.pages.flatMap((p) => p.items).find((i) => i.id === id);
  if (!item || item.read) return data;
  const shift = (counts: Record<string, number>, key: string | null, by: number) => ({
    ...counts,
    ...(key !== null && { [key]: Math.max(0, (counts[key] ?? 0) + by) }),
  });
  return {
    ...data,
    pages: data.pages.map(({ items, next, counts }) => ({
      next,
      items: items.map((i) => (i.id === id ? { ...i, read: true } : i)),
      counts: {
        state: shift(shift(counts.state, "unread", -1), "read", 1),
        // Under a state filter, reading also moves the item between the other filters' counts.
        kind: search.state ? shift(shift(counts.kind, item.kind, -1), "all", -1) : counts.kind,
        project: search.state ? shift(shift(counts.project, item.project, -1), "all", -1) : counts.project,
      },
    })),
  };
}

/** Pages start at the top, except when only a notification opens or closes over the Inbox. */
export function keepsScroll(from: string | undefined, to: string): boolean {
  const inbox = (path: string) => path === "/inbox" || path.startsWith("/inbox/");
  return from !== undefined && inbox(from) && inbox(to);
}
