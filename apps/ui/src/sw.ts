/// <reference lib="webworker" />
export {};

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST?: { url: string }[] };

// The app shell, kept so the installed app opens while the heart is unreachable (ADR 0100).
const SHELL_CACHE = "boros-shell-v1";
const IDEA_SYNC_TAG = "boros-ideas";

const shellUrls = (): string[] => ["/", ...(self.__WB_MANIFEST ?? []).map((e) => e.url)];

self.addEventListener("install", (event) => {
  // A shell that could not be cached fails the install: the earlier worker stays and the browser tries again.
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(shellUrls()))
      .then(() => self.skipWaiting()),
  );
});
self.addEventListener("activate", (e) =>
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  ),
);

/** A page from the heart; the cached shell when it does not answer or a gateway answers for it (502 to 504). */
async function shellWhenUnreachable(request: Request): Promise<Response> {
  let answer: Response | undefined;
  try {
    answer = await fetch(request);
    if (answer.status < 502 || answer.status > 504) return answer;
  } catch (e) {
    console.warn("boros: the heart cannot be reached, opening the kept app shell", e);
  }
  return (await caches.match("/")) ?? answer ?? Response.error();
}

/** The shell answers pages and static files; the heart's API and live socket always go to the network. */
self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/ws")) return;
  if (request.mode === "navigate") {
    event.respondWith(shellWhenUnreachable(request));
    return;
  }
  event.respondWith(caches.match(request).then((hit) => hit ?? fetch(request)));
});

/** How long a window may take to send the ideas before the sync counts as failed and is tried again. */
const SYNC_REPLY_MS = 60_000;

/** Asks one window to send the ideas it keeps, and waits for it to say whether all of them went. */
function sendThrough(window: Client): Promise<boolean> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const done = (sent: boolean) => {
      clearTimeout(giveUp);
      channel.port1.close();
      resolve(sent);
    };
    const giveUp = setTimeout(() => done(false), SYNC_REPLY_MS);
    channel.port1.onmessage = (reply) => done((reply.data as { sent?: unknown } | null)?.sent === true);
    window.postMessage({ type: IDEA_SYNC_TAG }, [channel.port2]);
  });
}

// Background Sync: the ideas wait in the window's storage, which a worker cannot read, so an open window sends them
// and answers when they are with the heart. The sync fails, and the browser tries it again later, while no window is
// open or an idea is left; the app also sends them itself whenever it starts (ADR 0100).
self.addEventListener("sync", (event) => {
  const e = event as Event & { tag?: string; waitUntil: (p: Promise<unknown>) => void };
  if (e.tag !== IDEA_SYNC_TAG) return;
  e.waitUntil(
    self.clients.matchAll({ type: "window" }).then(async (windows) => {
      if (windows.length === 0) throw new Error("no window to send the ideas");
      const sent = await Promise.all(windows.map(sendThrough));
      if (!sent.includes(true)) throw new Error("ideas are still waiting on the device");
    }),
  );
});

self.addEventListener("push", (event) => {
  const data = event.data?.json() as { title: string; body: string; url: string } | undefined;
  if (!data) return;
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      data: { url: data.url },
      icon: "/icon-192.png",
      badge: "/monochrome-192.png", // Android paints only its shape in the status bar
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data as { url?: string })?.url ?? "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window" }).then((clients) => {
      const open = clients.find((c) => "focus" in c);
      if (open) {
        void open.navigate(url);
        return open.focus();
      }
      return self.clients.openWindow(url);
    }),
  );
});
