/** The text of the property list of a launch agent, and what is read back from it. */

export type AgentSpec = {
  readonly label: string;
  readonly arguments: readonly string[];
  /** The only variable of the environment that is written: the list of folders where programs are. */
  readonly path: string | undefined;
  readonly workingDirectory: string;
  readonly logFile: string;
};

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/** The reverse of escapeXml: `&amp;` goes last, so that `&amp;lt;` comes back as `&lt;`. */
function unescapeXml(value: string): string {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function text(value: string): string {
  return `<string>${escapeXml(value)}</string>`;
}

export function propertyList(spec: AgentSpec): string {
  const environment =
    spec.path === undefined
      ? []
      : [
          "  <key>EnvironmentVariables</key>",
          "  <dict>",
          "    <key>PATH</key>",
          `    ${text(spec.path)}`,
          "  </dict>",
        ];
  return `${[
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  ${text(spec.label)}`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    ...spec.arguments.map((argument) => `    ${text(argument)}`),
    "  </array>",
    ...environment,
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>KeepAlive</key>",
    "  <true/>",
    "  <key>WorkingDirectory</key>",
    `  ${text(spec.workingDirectory)}`,
    "  <key>StandardOutPath</key>",
    `  ${text(spec.logFile)}`,
    "  <key>StandardErrorPath</key>",
    `  ${text(spec.logFile)}`,
    "</dict>",
    "</plist>",
  ].join("\n")}\n`;
}

/**
 * The names of the variables that an installed service is started with, as its property list says:
 * the keys of its `EnvironmentVariables`. Their values are never read, since one may be a secret.
 */
export function variablesOf(list: string): string[] {
  const environment = /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(list)?.[1] ?? "";
  return [...environment.matchAll(/<key>([^<]*)<\/key>/g)].map((found) => unescapeXml(found[1] ?? ""));
}

/**
 * The address that an installed service is told to listen on, as its property list says: what follows
 * `--listen` in the arguments of the program, in the next one or after an equals sign.
 */
export function listenAddressOf(list: string): string | undefined {
  const found = /<string>--listen(?:=|<\/string>\s*<string>)([^<]*)<\/string>/.exec(list);
  const written = found?.[1];
  return written === undefined ? undefined : unescapeXml(written);
}

/** The log file that an installed service writes to, as its property list says. */
export function logFileOf(list: string): string | undefined {
  const found = /<key>StandardOutPath<\/key>\s*<string>([^<]*)<\/string>/.exec(list);
  const written = found?.[1];
  return written === undefined ? undefined : unescapeXml(written);
}
