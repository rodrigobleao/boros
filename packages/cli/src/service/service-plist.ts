import { resolve } from "node:path";
import { DEFAULT_DATA_DIR } from "../constants.ts";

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

function argumentAfter(list: string, flag: string): string | undefined {
  const found = list.match(new RegExp(`<string>${flag}(?:=|</string>\\s*<string>)([^<]*)</string>`));
  const written = found?.[1];
  return written === undefined ? undefined : unescapeXml(written);
}

function textOfKey(list: string, key: string): string | undefined {
  const found = list.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`));
  const written = found?.[1];
  return written === undefined ? undefined : unescapeXml(written);
}

export function programArgumentsOf(list: string): string[] {
  const written = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(list)?.[1] ?? "";
  return [...written.matchAll(/<string>([^<]*)<\/string>/g)].map(([, word = ""]) => unescapeXml(word));
}

export function listenAddressOf(list: string): string | undefined {
  return argumentAfter(list, "--listen");
}

export function logFileOf(list: string): string | undefined {
  return textOfKey(list, "StandardOutPath");
}

const LAUNCHD_WORKING_DIRECTORY = "/";

export type ServiceFiles = { readonly dataDir: string; readonly policyFile: string | undefined };

export function serviceFilesOf(list: string): ServiceFiles {
  const folder = textOfKey(list, "WorkingDirectory") ?? LAUNCHD_WORKING_DIRECTORY;
  const policy = argumentAfter(list, "--policy");
  return {
    dataDir: resolve(folder, argumentAfter(list, "--data") ?? DEFAULT_DATA_DIR),
    policyFile: policy === undefined ? undefined : resolve(folder, policy),
  };
}
