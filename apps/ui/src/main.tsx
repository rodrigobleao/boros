import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  redirect,
} from "@tanstack/react-router";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { PendingRunSummary } from "./components/RunSummary";
import { Shell } from "./components/Shell";
import { api } from "./lib/api";
import { parseChatSearch } from "./lib/board-empty";
import { LiveContext } from "./lib/hooks";
import { heartUnreachable, ideaOutbox, rememberProjects, syncIdeasWhenReachable } from "./lib/idea-outbox";
import { parseInboxSearch } from "./lib/inbox";
import { Live } from "./lib/live";
import { parseBoardSearch } from "./lib/notification";
import { type CardStorage, forgetCards, persistCards } from "./lib/query-persist";
import { ActivityPage } from "./routes/activity";
import { AiPage } from "./routes/ai";
import { FeastPage } from "./routes/feast";
import { IncidentsPage } from "./routes/incidents";
import {
  ApprovalsPage,
  BoardPage,
  CardRedirect,
  DigestPage,
  FangPage,
  HeadChatPage,
  HomePage,
  IdeaCapturePage,
  InboxPage,
  LoginPage,
  NewProjectPage,
  NotificationRoute,
  ProjectChatPage,
  ProjectsPage,
  RunSummaryPage,
  TrailPage,
} from "./routes/pages";
import { PreyPage } from "./routes/prey";
import { SettingsPage } from "./routes/settings";
import { UsagePage } from "./routes/usage";
import "./styles.css";

// An ended run's summary the user has not seen opens over any page (UI-35).
const rootRoute = createRootRoute({
  component: () => (
    <>
      <Outlet />
      <PendingRunSummary />
    </>
  ),
});
const shell = createRoute({ getParentRoute: () => rootRoute, id: "shell", component: Shell });
const home = createRoute({ getParentRoute: () => shell, path: "/", component: HomePage });
const newProject = createRoute({ getParentRoute: () => shell, path: "/new", component: NewProjectPage });
const projectChat = createRoute({
  getParentRoute: () => shell,
  path: "/p/$project",
  validateSearch: parseChatSearch,
  component: ProjectChatPage,
});
const fang = createRoute({
  getParentRoute: () => shell,
  path: "/p/$project/fang/$session",
  component: FangPage,
});
const headChat = createRoute({
  getParentRoute: () => shell,
  path: "/p/$project/chat/$session",
  component: HeadChatPage,
});
const trail = createRoute({ getParentRoute: () => shell, path: "/p/$project/trail", component: TrailPage });
const activity = createRoute({
  getParentRoute: () => shell,
  path: "/p/$project/activity",
  component: ActivityPage,
});
const incidentsRoute = createRoute({
  getParentRoute: () => shell,
  path: "/p/$project/incidents",
  component: IncidentsPage,
});
const digest = createRoute({
  getParentRoute: () => shell,
  path: "/p/$project/digest",
  component: DigestPage,
});
const runSummary = createRoute({
  getParentRoute: () => shell,
  path: "/p/$project/runs/$run",
  component: RunSummaryPage,
});
const board = createRoute({
  getParentRoute: () => shell,
  path: "/p/$project/board",
  validateSearch: parseBoardSearch,
  component: BoardPage,
});
// An old card link: the board with the card open, whichever way the link names it.
const cardLink = createRoute({
  getParentRoute: () => shell,
  path: "/cards/$project/$card",
  component: CardRedirect,
});
const feast = createRoute({ getParentRoute: () => shell, path: "/feast", component: FeastPage });
const usage = createRoute({ getParentRoute: () => shell, path: "/usage", component: UsagePage });
const settings = createRoute({ getParentRoute: () => shell, path: "/settings", component: SettingsPage });
const ai = createRoute({ getParentRoute: () => shell, path: "/ai", component: AiPage });
const inbox = createRoute({
  getParentRoute: () => shell,
  path: "/inbox",
  validateSearch: parseInboxSearch,
  component: InboxPage,
});
const notification = createRoute({
  getParentRoute: () => inbox,
  path: "$notification",
  component: NotificationRoute,
});
// The Inbox's earlier address, kept for bookmarks and pushes already on a device.
const notifications = createRoute({
  getParentRoute: () => shell,
  path: "/notifications",
  beforeLoad: () => {
    throw redirect({ to: "/inbox", search: {}, replace: true });
  },
});
const approvals = createRoute({ getParentRoute: () => shell, path: "/approvals", component: ApprovalsPage });
const prey = createRoute({ getParentRoute: () => shell, path: "/prey", component: PreyPage });
const ideaCapture = createRoute({ getParentRoute: () => shell, path: "/idea", component: IdeaCapturePage });
const projects = createRoute({ getParentRoute: () => shell, path: "/projects", component: ProjectsPage });

const routeTree = rootRoute.addChildren([
  shell.addChildren([
    home,
    newProject,
    projectChat,
    headChat,
    fang,
    trail,
    activity,
    incidentsRoute,
    digest,
    runSummary,
    board,
    cardLink,
    feast,
    usage,
    ai,
    settings,
    inbox.addChildren([notification]),
    notifications,
    approvals,
    projects,
    ideaCapture,
    prey,
  ]),
]);
const router = createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

const qc = new QueryClient({
  defaultOptions: { queries: { retry: (n, e) => n < 2 && !(e as { status?: number }).status } },
});
const live = new Live(qc);

/** The last loaded cards are on screen before the heart answers (FIX-59). null: the browser refuses storage. */
function keepCards(): CardStorage | null {
  try {
    persistCards(qc, window.localStorage);
    return window.localStorage;
  } catch (e) {
    console.warn("boros: the board is not kept between reloads", e);
    return null;
  }
}
const cardStorage = keepCards();

function App() {
  const status = useQuery({
    queryKey: ["auth"],
    queryFn: () => api<{ authenticated: boolean; hasDevices: boolean }>("GET", "/api/auth/status"),
  });
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    const onLost = () => void qc.invalidateQueries({ queryKey: ["auth"] });
    window.addEventListener("boros:unauthenticated", onLost);
    return () => window.removeEventListener("boros:unauthenticated", onLost);
  }, []);

  useEffect(() => {
    if (status.data?.authenticated && !connected) {
      live.connect();
      setConnected(true);
    }
  }, [status.data?.authenticated, connected]);

  const signedOut = status.data?.authenticated === false;
  useEffect(() => {
    if (signedOut && cardStorage) forgetCards(qc, cardStorage);
  }, [signedOut]);

  // Remembered for idea capture, which has to work when the heart cannot be reached.
  const state = useQuery({
    queryKey: ["idea-projects"],
    queryFn: () => api<{ projects: { slug: string }[] }>("GET", "/api/state"),
    enabled: status.data?.authenticated === true,
    refetchInterval: 5 * 60_000,
  });
  const known = state.data?.projects;
  useEffect(() => {
    if (known)
      rememberProjects(
        window.localStorage,
        known.map((p) => p.slug),
      );
  }, [known]);

  if (!status.data) {
    // A cold start with the heart out of reach: the cached shell opens on idea capture, the one thing that needs no
    // heart. The first failed try is enough: the query goes on trying, and the app opens when the heart answers.
    return heartUnreachable(status.failureReason) ? <IdeaCapturePage /> : null;
  }
  if (!status.data.authenticated)
    return <LoginPage hasDevices={status.data.hasDevices} onDone={() => void qc.invalidateQueries()} />;
  return <RouterProvider router={router} />;
}

// Ideas saved offline go out when the app starts, when the network returns and when Background Sync fires.
syncIdeasWhenReachable(
  ideaOutbox(),
  window,
  "serviceWorker" in navigator ? navigator.serviceWorker : undefined,
);

const el = document.getElementById("root");
if (el)
  createRoot(el).render(
    <StrictMode>
      <QueryClientProvider client={qc}>
        <LiveContext.Provider value={live}>
          <App />
        </LiveContext.Provider>
      </QueryClientProvider>
    </StrictMode>,
  );
