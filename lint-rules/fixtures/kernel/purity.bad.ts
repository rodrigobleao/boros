export function stamp(): number {
  return Date.now(); // expect: lint/style/noRestrictedGlobals
}

export function region(): string | undefined {
  return process.env["REGION"]; // expect: lint/style/noRestrictedGlobals
}

export function report(message: string): void {
  console.log(message); // expect: lint/style/noRestrictedGlobals
}

export function newId(): string {
  return crypto.randomUUID(); // expect: lint/style/noRestrictedGlobals
}

export function later(run: () => void): void {
  setTimeout(run, 0); // expect: lint/style/noRestrictedGlobals
}
