import { type IncomingHttpHeaders, type IncomingMessage, request } from "node:http";

/** What the server answered: its status, its headers, and its body as text. */
export type Answered = {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly text: string;
};

export type Addressed = {
  /** The Host header of the request. Nothing sends none. */
  readonly host: string | undefined;
  readonly method?: string;
  readonly path: string;
  readonly headers?: Record<string, string>;
  readonly body?: string;
};

/**
 * Sends a request to the server at a URL with the Host header chosen, or with none, which `fetch`
 * cannot do: it writes that header itself, from the URL it calls.
 */
export async function sendAddressedTo(url: string, addressed: Addressed): Promise<Answered> {
  const { hostname, port } = new URL(url);
  const { host, method = "GET", path, headers = {}, body } = addressed;
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const sent = request(
      {
        hostname,
        port,
        path,
        method,
        setHost: false,
        headers: { ...headers, ...(host === undefined ? {} : { host }) },
      },
      resolve,
    );
    sent.on("error", reject);
    sent.end(body);
  });
  const chunks: Buffer[] = [];
  for await (const chunk of response)
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return {
    status: response.statusCode ?? 0,
    headers: response.headers,
    text: Buffer.concat(chunks).toString("utf8"),
  };
}
