import { type IncomingHttpHeaders, request, Server } from "node:http";
import { duplexPair } from "node:stream";
import { text } from "node:stream/consumers";
import { vi } from "vitest";

export type AnswerWithoutPort = {
  readonly status: number | undefined;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
};

export type ApiWithoutPort = {
  ask(method: "GET" | "POST", path: string, token?: string, body?: object): Promise<AnswerWithoutPort>;
};

export function openApisWithoutPort(): ApiWithoutPort {
  let latest: Server | undefined;
  vi.spyOn(Server.prototype, "address").mockReturnValue({ address: "127.0.0.1", family: "IPv4", port: 9 });
  vi.spyOn(Server.prototype, "listen").mockImplementation(function (this: Server, ...given: unknown[]) {
    latest = this;
    const onListening = given.at(-1);
    if (typeof onListening === "function") onListening();
    return this;
  });
  return {
    ask: async (method, path, token, body) => {
      const [ofClient, ofServer] = duplexPair();
      latest?.emit("connection", ofServer);
      const headers = {
        host: "127.0.0.1",
        connection: "close",
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      };
      const { promise, resolve, reject } = Promise.withResolvers<AnswerWithoutPort>();
      const asked = request({ method, path, headers, createConnection: () => ofClient }, (answer) => {
        const { statusCode: status, headers: given } = answer;
        text(answer).then((read) => resolve({ status, headers: given, body: read }), reject);
      });
      asked.on("error", reject);
      asked.end(body === undefined ? undefined : JSON.stringify(body));
      return promise;
    },
  };
}
