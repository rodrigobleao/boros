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

/** The shell answers pages and static files; the heart's API and live socket always go to the network. */
self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/ws")) return;
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(async () => (await caches.match("/")) ?? Response.error()));
    return;
  }
  event.respondWith(caches.match(request).then((hit) => hit ?? fetch(request)));
});

// Background Sync: the ideas wait on the device, so an open window sends them. With none open the sync fails and
// the browser tries again later.
self.addEventListener("sync", (event) => {
  const e = event as Event & { tag?: string; waitUntil: (p: Promise<unknown>) => void };
  if (e.tag !== IDEA_SYNC_TAG) return;
  e.waitUntil(
    self.clients.matchAll({ type: "window" }).then((windows) => {
      if (windows.length === 0) throw new Error("no window to send the ideas");
      for (const w of windows) w.postMessage({ type: IDEA_SYNC_TAG });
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
