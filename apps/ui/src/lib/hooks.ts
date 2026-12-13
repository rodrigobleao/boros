import {
  type Card,
  type ChatMessage,
  type FeastState,
  type IdleReason,
  type InterviewQueueView,
  type ProjectInfo,
  type SessionInfo,
  type Settings,
  UsageMetrics,
  type UsageRange,
  type UsageSnapshot,
} from "@boros/shared";
import { useQuery } from "@tanstack/react-query";
import { createContext, useContext, useSyncExternalStore } from "react";
import { api } from "./api";
import { UnreadTracker } from "./chats";
import type { Live } from "./live";
import { PinnedProjects } from "./projectTabs";

export const LiveContext = createContext<Live | null>(null);
/** Which chats have a message the user has not seen. */
export const unread = new UnreadTracker();
export const useUnread = (): UnreadTracker => {
  useSyncExternalStore(unread.subscribe, unread.snapshot);
  return unread;
};

const pinnedProjects = new PinnedProjects(() => localStorage);
/** The projects the user pinned in the header, kept on this device. */
export const usePinnedProjects = (): { pinned: readonly string[]; toggle: (slug: string) => void } => {
  const pinned = useSyncExternalStore(pinnedProjects.subscribe, pinnedProjects.snapshot);
  return { pinned, toggle: pinnedProjects.toggle };
};

export const useLive = () => {
  const live = useContext(LiveContext);
  if (!live) throw new Error("Live not provided");
  return live;
};

/** Something waiting for the user: a tap in the chat (a head's card action) or Face ID / Touch ID. */
export interface PendingAction {
  id: string;
  project: string | null;
  /** The chat that raised it: a head's, or a fang's for a write or widening request. */
  sessionId: string | null;
  confirm: "tap" | "biometric";
  summary: string;
  action: { action: string };
}

export interface HeartState {
  brainVersion: string;
  projects: ProjectInfo[];
  usage: UsageSnapshot[];
  /** The runtime whose session window Feast plans around (the one playing the fang role). */
  feastRuntime: string;
  unread: number;
  approvals: string[];
  pendingActions: PendingAction[];
  /** lick all interviews waiting for a question only the user can answer (ADR 0030). */
  interviewsWaiting?: number;
  /** Why nothing runs in each project although a card is Ready; null when nothing is idle (UI-49). */
  idleReasons?: Record<string, IdleReason | null>;
  leases: Array<{ project: string; card: string; scopes: string[] }>;
  settings: { commands: Settings["commands"]; runtimes: Settings["runtimes"] };
}

export const useHeart = () =>
  useQuery({
    queryKey: ["state"],
    queryFn: () => api<HeartState>("GET", "/api/state"),
    refetchInterval: 30_000,
  });

export const useSessions = (project: string | null) =>
  useQuery({
    queryKey: ["sessions", project ?? ""],
    queryFn: () => api<SessionInfo[]>("GET", `/api/sessions?project=${encodeURIComponent(project ?? "")}`),
  });

export const useMessages = (sessionId: string | undefined) =>
  useQuery({
    queryKey: ["messages", sessionId],
    queryFn: () => api<ChatMessage[]>("GET", `/api/sessions/${sessionId}/messages`),
    enabled: Boolean(sessionId),
  });

export const useCards = (project: string) =>
  useQuery({
    queryKey: ["cards", project],
    queryFn: () => api<Card[]>("GET", `/api/projects/${project}/cards`),
    refetchInterval: 60_000,
    enabled: Boolean(project),
  });

/** The project's `lick all` queue (ADR 0030), or null when none runs. */
export const useInterviewQueue = (project: string) =>
  useQuery({
    queryKey: ["interviews", project],
    queryFn: () =>
      api<InterviewQueueView | null>("GET", `/api/projects/${encodeURIComponent(project)}/interviews`),
    refetchInterval: 30_000,
    enabled: Boolean(project),
  });

export const useFeast = () =>
  useQuery({ queryKey: ["feast"], queryFn: () => api<FeastState>("GET", "/api/feast") });

/** The usage screen's numbers for a period (GET /api/usage). */
export const useUsageMetrics = (range: UsageRange) =>
  useQuery({
    queryKey: ["usage-metrics", range],
    queryFn: async () => UsageMetrics.parse(await api("GET", `/api/usage?range=${range}`)),
    refetchInterval: 60_000,
  });

export const useUsage = () => {
  const heart = useHeart();
  return heart.data?.usage ?? [];
};

export function timeUntil(iso: string | null): string {
  if (!iso) return "unknown";
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return "now";
  const h = Math.floor(ms / 3_600_000);
  const m = Math.round((ms % 3_600_000) / 60_000);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

/** "5h" for a 300-minute window; "Session" when the runtime did not say. */
export function hoursLabel(minutes: number | null): string {
  if (!minutes) return "Session";
  return minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`;
}
