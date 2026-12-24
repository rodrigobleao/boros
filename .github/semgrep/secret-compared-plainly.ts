export function isSignatureRight(signature: string, expected: string): boolean {
  // ruleid: boros.secret-compared-plainly
  return signature === expected;
}

export function isTokenOfCaller(caller: { token: string }, known: string): boolean {
  // ruleid: boros.secret-compared-plainly
  return caller.token !== known;
}

export function isSecretGiven(secret: string | undefined): boolean {
  // ok: boros.secret-compared-plainly
  return secret !== undefined;
}

export function isSecretEmpty(secret: string): boolean {
  // ok: boros.secret-compared-plainly
  return secret === "";
}

export function isSecretSet(secret: string): boolean {
  // ok: boros.secret-compared-plainly
  return secret !== "";
}

export function isTokenMissing(token: string | undefined): boolean {
  // ok: boros.secret-compared-plainly
  return token === undefined;
}

export function hasNoTokensLeft(tokens: number): boolean {
  // ok: boros.secret-compared-plainly
  return tokens === 0;
}
