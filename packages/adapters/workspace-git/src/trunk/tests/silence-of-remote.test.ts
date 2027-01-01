import { ForgeGaveNoAnswer } from "@boros/application";
import { describe, expect, it } from "vitest";
import type { GitResult } from "../../shared/git.ts";
import { makeErrorOfFailedRemoteCall } from "../silence-of-remote.ts";

const ADDRESS = "https://example.test/acme/shop.git/";
const LAST_WORDS_OF_SSH = [
  "fatal: Could not read from remote repository.",
  "",
  "Please make sure you have the correct access rights",
  "and the repository exists.",
].join("\n");

const atHttps = (words: string) => `fatal: unable to access '${ADDRESS}': ${words}`;
const atRpc = (words: string) =>
  `error: RPC failed; ${words}\nfatal: the remote end hung up unexpectedly\nEverything up-to-date`;
const atSsh = (words: string) => `${words}\r\n${LAST_WORDS_OF_SSH}`;

const failedWith = (output: string): GitResult => ({ ok: false, output, status: 128 });
const errorOf = (output: string) => makeErrorOfFailedRemoteCall("It failed.", failedWith(output));

const SILENT_OVER_HTTPS = [
  "Could not resolve host: example.test",
  "Couldn't resolve host name",
  "Resolving timed out after 300000 milliseconds",
  "Failed to connect to example.test port 443 after 12 ms: Couldn't connect to server",
  "Failed to connect to example.test port 443: Connection refused",
  "Failed to connect to example.test port 443: Operation timed out",
  "Could not connect to server",
  "Couldn't connect to server",
  "Connection timed out after 300001 milliseconds",
  "Operation timed out after 300001 milliseconds with 0 bytes received",
  "Connection timeout after 300001 ms",
  "SSL connection timeout",
  "SSL/TLS connection timeout",
  "Timeout was reached",
  "Operation too slow. Less than 1 bytes/sec transferred the last 60 seconds",
  "Recv failure: Connection reset by peer",
  "Send failure: Broken pipe",
  "Empty reply from server",
  "Server returned nothing (no headers, no data)",
  "Failure when receiving data from the peer",
  "Failed sending data to the peer",
  "transfer closed with outstanding read data remaining",
  "HTTP/2 stream 5 was not closed cleanly: CANCEL (err 8)",
  "HTTP/2 stream 7 was reset",
  "Error in the HTTP2 framing layer",
  "Stream error in the HTTP/2 framing layer",
  "OpenSSL SSL_read: Connection reset by peer, errno 104",
  "OpenSSL SSL_connect: SSL_ERROR_SYSCALL in connection to example.test:443",
  "LibreSSL SSL_read: SSL_ERROR_SYSCALL, errno 54",
  "OpenSSL SSL_read: OpenSSL/3.0.13: error:0A000126:SSL routines::unexpected eof while reading, errno 0",
  "TLS connect error: error:0A000126:SSL routines::unexpected eof while reading",
  "GnuTLS recv error (-110): The TLS connection was non-properly terminated.",
  "gnutls_handshake() failed: The TLS connection was non-properly terminated.",
  "The requested URL returned error: 429",
  "The requested URL returned error: 500",
  "The requested URL returned error: 503",
  "The requested URL returned error: 599",
];

const SILENT_OVER_SSH = [
  "ssh: Could not resolve hostname example.test: nodename nor servname provided, or not known",
  "ssh: Could not resolve hostname example.test: Temporary failure in name resolution",
  "ssh: connect to host example.test port 22: Connection refused",
  "ssh: connect to host example.test port 22: Operation timed out",
  "ssh: connect to host example.test port 22: No route to host",
  "ssh: connect to host example.test port 22: Network is unreachable",
  "Connection timed out during banner exchange",
  "Connection to 192.0.2.7 port 22 timed out",
  "kex_exchange_identification: read: Connection reset by peer",
  "kex_exchange_identification: Connection closed by remote host",
  "ssh_exchange_identification: Connection closed by remote host",
  "Connection closed by 192.0.2.7 port 22",
  "Connection reset by 192.0.2.7 port 22",
  "Connection to example.test closed by remote host.",
  "Timeout, server example.test not responding.",
  "Read from remote host example.test: Connection reset by peer",
  "client_loop: send disconnect: Broken pipe",
  "ssh_dispatch_run_fatal: Connection to 192.0.2.7 port 22: Broken pipe",
  "ssh_dispatch_run_fatal: Connection to 192.0.2.7 port 22: Connection reset by peer",
  "ssh_dispatch_run_fatal: Connection to 192.0.2.7 port 22: Operation timed out",
];

const SILENT = [
  ...SILENT_OVER_HTTPS.map(atHttps),
  `fatal: rate limited by '${ADDRESS}', please try again later`,
  `fatal: rate limited by '${ADDRESS}', please try again in 60 seconds`,
  atRpc("HTTP 503 curl 22 The requested URL returned error: 503"),
  atRpc("HTTP 429 curl 22 The requested URL returned error: 429"),
  atRpc("curl 56 Recv failure: Connection reset by peer"),
  atRpc("curl 92 HTTP/2 stream 5 was not closed cleanly: CANCEL (err 8)"),
  `remote: Internal Server Error\n${atHttps("The requested URL returned error: 500")}`,
  ...SILENT_OVER_SSH.map(atSsh),
  `To example.test:acme/shop.git\n ! [remote failure] main -> main (remote failed to report status)\n${atSsh("Connection to example.test closed by remote host.")}`,
];

const PUSH_REJECTED = [
  "remote: Nobody writes here.",
  "To example.test:acme/shop.git",
  " ! [remote rejected] main -> main (pre-receive hook declined)",
  "error: failed to push some refs to 'example.test:acme/shop.git'",
].join("\n");

const PUSH_BEHIND = [
  "To example.test:acme/shop.git",
  " ! [rejected]        main -> main (fetch first)",
  "error: failed to push some refs to 'example.test:acme/shop.git'",
].join("\n");

const REFUSED = [
  `fatal: Authentication failed for '${ADDRESS}'`,
  `remote: Invalid username or token.\nfatal: Authentication failed for '${ADDRESS}'`,
  "fatal: could not read Username for 'https://example.test': terminal prompts disabled",
  `remote: Repository not found.\nfatal: repository '${ADDRESS}' not found`,
  atHttps("The requested URL returned error: 403"),
  atHttps("The requested URL returned error: 400"),
  atHttps("SSL certificate problem: unable to get local issuer certificate"),
  atRpc("HTTP 413 curl 22 The requested URL returned error: 413"),
  atRpc("HTTP 413 curl 55 Send failure: Broken pipe"),
  atSsh("git@example.test: Permission denied (publickey)."),
  atSsh("Host key verification failed."),
  atSsh("ERROR: Repository not found."),
  PUSH_REJECTED,
  PUSH_BEHIND,
  "fatal: transport 'ext' not allowed",
  "fatal: '/srv/nowhere.git' does not appear to be a git repository\nfatal: Could not read from remote repository.",
  "fatal: couldn't find remote ref refs/heads/main",
];

const SAID_BEFORE_THE_END = [
  "Permission denied (publickey).",
  "git@example.test: Permission denied (publickey).",
  "Host key verification failed.",
  "Received disconnect from 192.0.2.7 port 22:2: Too many authentication failures",
  "ERROR: Repository not found.",
  PUSH_REJECTED,
  PUSH_BEHIND,
];

describe("a git that failed at a remote, by its words", () => {
  it.each(SILENT)("had no answer: %s", (output) => {
    const error = errorOf(output);
    expect(error).toBeInstanceOf(ForgeGaveNoAnswer);
    expect(error.message).toBe(`It failed. Git said: ${output}`);
  });

  it.each(REFUSED)("was refused: %s", (output) => {
    const error = errorOf(output);
    expect(error).not.toBeInstanceOf(ForgeGaveNoAnswer);
    expect(error.message).toBe(`It failed. Git said: ${output}`);
  });

  it.each(SAID_BEFORE_THE_END)("is a refusal though the connection was closed after it: %s", (said) => {
    const closed = atSsh("Connection closed by 192.0.2.7 port 22");
    expect(errorOf(closed)).toBeInstanceOf(ForgeGaveNoAnswer);
    expect(errorOf(`${said}\n${closed}`)).not.toBeInstanceOf(ForgeGaveNoAnswer);
  });

  it.each([
    "",
    LAST_WORDS_OF_SSH,
    "fatal: the remote end hung up unexpectedly",
    "fetch-pack: unexpected disconnect while reading sideband packet\nfatal: early EOF",
    "fatal: something that no git said before",
    atHttps("something that no curl said before"),
    atSsh("something that no SSH said before"),
  ])("is an ordinary failure when its words do not say why: %s", (output) => {
    expect(errorOf(output)).not.toBeInstanceOf(ForgeGaveNoAnswer);
  });

  it("is not taken for silent for what the remote itself says of another connection", () => {
    for (const silent of SILENT.flatMap((output) => output.split("\n")))
      expect(errorOf(`remote: ${silent}\n${LAST_WORDS_OF_SSH}`)).not.toBeInstanceOf(ForgeGaveNoAnswer);
  });

  it("had no answer when its time ended, whatever it said", () => {
    const output = "git was cut by its limit of 600000 ms";
    const cut: GitResult = { ok: false, output, status: undefined, isCutByLimit: true };
    const error = makeErrorOfFailedRemoteCall("It failed.", cut);
    expect(error).toBeInstanceOf(ForgeGaveNoAnswer);
    expect(error.message).toBe(`It failed. Git said: ${output}`);
  });
});
