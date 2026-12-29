import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import { z } from "zod";

export const LOOPBACK_ADDRESS = "127.0.0.1";

const ListeningAddressSchema = z.object({ port: z.number() });

export type WordListener = {
  readonly port: number;
  readonly hasHeardWord: () => boolean;
  readonly close: () => void;
};

export async function listenForWordOnLoopback(word: string): Promise<WordListener> {
  const connections: Socket[] = [];
  let isWordHeard = false;
  const server = createServer((connection) => {
    let heard = "";
    connections.push(connection);
    connection.on("data", (received) => {
      heard += String(received);
      isWordHeard ||= heard.includes(word);
    });
    // why: an error of a connection that nothing takes ends the process that probes; held by "goes on after a connection that was cut in the middle"
    connection.on("error", () => undefined);
  });
  server.listen(0, LOOPBACK_ADDRESS);
  await once(server, "listening");
  return {
    port: ListeningAddressSchema.parse(server.address()).port,
    hasHeardWord: () => isWordHeard,
    close: () => {
      server.close();
      for (const connection of connections) connection.destroy();
    },
  };
}
