import { createServer, request as httpRequest, type Server } from "node:http";
import { connect, type Socket } from "node:net";

/**
 * Whether a host is in an allowlist of domains: the domain itself or one of its subdomains, and `*.domain` for
 * subdomains only. Hosts compare case-insensitively, without a trailing dot.
 */
export function hostAllowed(host: string, domains: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (h === "") return false;
  return domains.some((raw) => {
    const d = raw.toLowerCase().replace(/\.$/, "");
    if (d.startsWith("*.")) return h.endsWith(d.slice(1));
    return h === d || h.endsWith(`.${d}`);
  });
}

/** The host and port of a CONNECT target (`host:port`, `[v6]:port`); null when malformed. */
export function connectTarget(target: string): { host: string; port: number } | null {
  const m = /^(?:\[([^\]]+)\]|([^:[\]]+)):(\d{1,5})$/.exec(target);
  if (!m) return null;
  const port = Number(m[3]);
  if (port < 1 || port > 65_535) return null;
  return { host: m[1] ?? m[2] ?? "", port };
}

export interface DomainProxy {
  port: number;
  close(): void;
}

/**
 * An HTTP proxy on 127.0.0.1 that only lets an agent reach the session's allowed domains (Seatbelt can only filter
 * by address, so the sandbox lets the agent reach this proxy alone). HTTPS goes through CONNECT; plain HTTP is
 * forwarded. Anything else is refused with 403.
 */
export function startDomainProxy(domains: readonly string[]): Promise<DomainProxy> {
  const server: Server = createServer((req, res) => {
    let url: URL;
    try {
      url = new URL(req.url ?? "");
    } catch {
      res.writeHead(400).end("absolute URL required");
      return;
    }
    if (url.protocol !== "http:" || !hostAllowed(url.hostname, domains)) {
      res.writeHead(403).end(`boros sandbox: ${url.hostname} is not an allowed domain`);
      return;
    }
    const upstream = httpRequest(
      url,
      { method: req.method, headers: { ...req.headers, host: url.host } },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      },
    );
    upstream.on("error", (e) => {
      if (res.headersSent) res.destroy(e);
      else res.writeHead(502).end(`boros sandbox proxy: ${e.message}`);
    });
    req.pipe(upstream);
  });
  // Tunnels outlive server.close(): the session's end must cut them too.
  const sockets = new Set<Socket>();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  server.on("connect", (req, socket, head) => {
    const target = connectTarget(req.url ?? "");
    if (!target || !hostAllowed(target.host, domains)) {
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const upstream = connect(target.port, target.host, () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on("error", () => socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"));
    socket.on("error", () => upstream.destroy());
    socket.on("close", () => upstream.destroy());
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("the sandbox proxy has no TCP port"));
        return;
      }
      resolve({
        port: address.port,
        close: () => {
          server.close();
          for (const s of sockets) s.destroy();
        },
      });
    });
  });
}
