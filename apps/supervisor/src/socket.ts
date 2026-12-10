import { chmodSync, existsSync, rmSync } from "node:fs";
import { connect, createServer, type Server } from "node:net";
import type { Duplex } from "node:stream";
import { SupervisorClient } from "./client";
import type { SupervisorHost } from "./host";
import type { Link, Message, Request } from "./protocol";

/** A link over a stream (a Unix socket): one JSON object per line. Lines that are not JSON are dropped. */
export function socketLink<In, Out>(socket: Duplex): Link<In, Out> {
  const messages: Array<(m: In) => void> = [];
  const closes: Array<() => void> = [];
  let buffer = "";
  let open = true;
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      if (!line.trim()) continue;
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        continue; // not a message: the schema check on the other side would refuse it anyway
      }
      for (const l of messages) l(value as In);
    }
  });
  const shut = () => {
    if (!open) return;
    open = false;
    for (const l of closes) l();
  };
  socket.on("close", shut);
  // The other side ended its half: nothing more will come, and nothing sent would be read.
  socket.on("end", () => {
    socket.destroy();
    shut();
  });
  socket.on("error", () => socket.destroy());
  return {
    send: (m) => {
      if (open) socket.write(`${JSON.stringify(m)}\n`);
    },
    onMessage: (l) => {
      messages.push(l);
    },
    onClose: (l) => {
      closes.push(l);
    },
    close: () => {
      shut();
      socket.end();
    },
  };
}

/**
 * Serve a host on a Unix socket only its owner may use. A leftover socket file from a previous supervisor is
 * replaced: the caller made sure no supervisor answers on it.
 */
export function listen(host: SupervisorHost, path: string): Promise<Server> {
  if (existsSync(path)) rmSync(path, { force: true });
  const server = createServer((socket) => host.connect(socketLink<Request, Message>(socket)));
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => {
      chmodSync(path, 0o600);
      server.off("error", reject);
      resolve(server);
    });
  });
}

/** Connect to the supervisor on its socket; rejects when nothing listens there. */
export function connectTo(path: string): Promise<SupervisorClient> {
  return new Promise((resolve, reject) => {
    const socket = connect(path);
    socket.once("error", reject);
    socket.once("connect", () => {
      socket.off("error", reject);
      resolve(new SupervisorClient(socketLink<Message, Request>(socket)));
    });
  });
}
