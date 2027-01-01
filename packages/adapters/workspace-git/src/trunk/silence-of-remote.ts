import { ForgeGaveNoAnswer } from "@boros/application";
import type { GitResult } from "../shared/git.ts";

const WORDS_OF_CURL_IN_LINE = /^(?:fatal: unable to access '.*': |error: RPC failed; curl \d+ )(.*)/;

const CURL_GOT_NO_ANSWER: readonly RegExp[] = [
  /Could(?:n't| not) resolve host/,
  /Resolving timed out after /,
  /Failed to connect to /,
  /Could(?:n't| not) connect to server/,
  /(?:Connection|Operation) timed out after /,
  /Connection timeout after /,
  /SSL(?:\/TLS)? connection timeout/,
  /Timeout was reached/,
  /Operation too slow\. /,
  /(?:Recv|Send) failure: /,
  /Empty reply from server/,
  /Server returned nothing /,
  /(?:Failure when receiving data from|Failed sending data to) the peer/,
  /transfer closed with /,
  /HTTP\/2 stream \d+ was /,
  /(?:Error in the HTTP2|Stream error in the HTTP\/2) framing layer/,
  /(?:OpenSSL|LibreSSL) SSL_\w+: (?:Connection reset by peer|SSL_ERROR_SYSCALL)/,
  /(?:TLS connect error|(?:OpenSSL|LibreSSL) SSL_\w+): .*unexpected eof while reading/,
  /(?:GnuTLS recv error \(-\d+\)|gnutls_handshake\(\) failed): The TLS connection was non-properly terminated/,
  /The requested URL returned error: (?:429|5\d\d)/,
];

const LINE_SAYS_NO_ANSWER: readonly RegExp[] = [
  /fatal: rate limited by '.*', please try again /,
  /error: RPC failed; HTTP (?:429|5\d\d)/,
  /ssh: Could not resolve hostname /,
  /ssh: connect to host /,
  /Connection timed out during banner exchange/,
  /Connection to \S+ port \d+ timed out/,
  /(?:ssh|kex)_exchange_identification: (?:Connection closed by remote host|read: )/,
  /Connection (?:closed|reset) by \S+ port \d+/,
  /Connection to \S+ closed by remote host/,
  /Timeout, server \S+ not responding/,
  /Read from remote host \S+: /,
  /client_loop: send disconnect: /,
  /ssh_dispatch_run_fatal: Connection to \S+ port \d+: (?:Broken pipe|Connection reset|(?:Connection|Operation) timed out)/,
];

// why: SSH and a server may close the connection after they refused, and those words alone would have the refusal asked for ever; held by "is a refusal though the connection was closed after it: %s"
const LINE_SAYS_REFUSED: readonly RegExp[] = [
  /(?:\S+@\S+: )?Permission denied \(/,
  /Host key verification failed/,
  /Received disconnect from .*: Too many authentication failures/,
  /ERROR: /,
  / ! \[(?:remote )?rejected\] /,
];

function startsWithAnyOf(patterns: readonly RegExp[], text: string): boolean {
  return patterns.some((pattern) => text.search(pattern) === 0);
}

function isLineOfNoAnswer(line: string): boolean {
  if (startsWithAnyOf(LINE_SAYS_NO_ANSWER, line)) return true;
  const saidByCurl = WORDS_OF_CURL_IN_LINE.exec(line)?.[1];
  return saidByCurl !== undefined && startsWithAnyOf(CURL_GOT_NO_ANSWER, saidByCurl);
}

function hasRemoteGivenNoAnswer({ isCutByLimit, output }: GitResult): boolean {
  if (isCutByLimit) return true;
  const lines = output.split("\n");
  if (lines.some((line) => startsWithAnyOf(LINE_SAYS_REFUSED, line))) return false;
  return lines.some(isLineOfNoAnswer);
}

export function makeErrorOfFailedRemoteCall(whatFailed: string, asked: GitResult): Error {
  const message = `${whatFailed} Git said: ${asked.output}`;
  return hasRemoteGivenNoAnswer(asked) ? new ForgeGaveNoAnswer(message) : new Error(message);
}
