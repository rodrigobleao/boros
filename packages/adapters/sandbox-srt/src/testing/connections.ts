import { once } from "node:events";
import { connect, type Socket } from "node:net";
import { setImmediate as nextTurnOfTheLoop } from "node:timers/promises";
import type { WordListener } from "../probe-listener.ts";

const LOOPBACK = "127.0.0.1";

export async function connectTo(port: number, address = LOOPBACK): Promise<Socket> {
  const connection = connect(port, address);
  await once(connection, "connect");
  return connection;
}

export async function sayInOneConnection({ port }: WordListener, ...pieces: string[]): Promise<void> {
  const connection = await connectTo(port);
  for (const piece of pieces) connection.write(piece);
  connection.end();
  await once(connection, "close");
}

export async function untilWordIsHeard(listener: WordListener): Promise<void> {
  while (!listener.hasHeardWord()) await nextTurnOfTheLoop();
}
