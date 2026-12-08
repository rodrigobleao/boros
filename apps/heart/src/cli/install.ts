import { join } from "node:path";

/** The launchd agent of the heart. */
export const HEART_LABEL = "dev.boros.heart";
/** The launchd agent that mounts the state volume. */
export const VOLUME_LABEL = "dev.boros.volume";
/** The volume script in the repository; `boros install` copies it outside the volume. */
export const MOUNT_SCRIPT = join(import.meta.dirname, "../../scripts/mount-volume.sh");

/** Environment variables `boros install` passes to the heart when they are set where it runs. */
export const PASSED_ENV = [
  "BOROS_REPO_DIR",
  "BOROS_DEV_ROOT",
  "BOROS_SETTINGS_DIR",
  "BOROS_PREY_DIR",
] as const;

function xml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function envDict(env: Record<string, string>): string {
  return Object.entries(env)
    .map(([k, v]) => `<key>${xml(k)}</key><string>${xml(v)}</string>`)
    .join("");
}

function plist(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
${body}
</dict></plist>
`;
}

export interface HeartPlistOptions {
  /** The tsx binary and the heart's entry point. */
  program: string[];
  repo: string;
  /** The real state folder: launchd only keeps the heart alive while it exists. */
  stateDir: string;
  /** The state folder's identity, which the heart checks at boot (BOROS_HOME_ID). */
  homeId: string;
  logs: string;
  env: Record<string, string>;
}

/**
 * The heart's agent. KeepAlive is a PathState on the state folder: launchd starts the heart when the folder appears
 * (its volume mounted) and does not restart it while it is missing; the heart's boot guard refuses anything else.
 */
export function heartPlist(o: HeartPlistOptions): string {
  const env = { ...o.env, BOROS_HOME: o.stateDir, BOROS_HOME_ID: o.homeId };
  return plist(`  <key>Label</key><string>${HEART_LABEL}</string>
  <key>ProgramArguments</key><array>${o.program.map((a) => `<string>${xml(a)}</string>`).join("")}</array>
  <key>WorkingDirectory</key><string>${xml(o.repo)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>PathState</key><dict><key>${xml(o.stateDir)}</key><true/></dict></dict>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>EnvironmentVariables</key><dict>${envDict(env)}</dict>
  <key>StandardOutPath</key><string>${xml(join(o.logs, "heart.log"))}</string>
  <key>StandardErrorPath</key><string>${xml(join(o.logs, "heart.err.log"))}</string>`);
}

export interface VolumePlistOptions {
  /** The mount script, copied outside the volume. */
  script: string;
  /** Where the volume mounts (/Volumes/<name>). */
  mount: string;
  /** The disk image that holds the volume; null for a disk mounted by name. */
  image: string | null;
  /** Folder for the agent's log, outside the volume. */
  logs: string;
}

/** The volume agent: runs at login and whenever a file system mounts (the image's disk appearing). */
export function volumePlist(o: VolumePlistOptions): string {
  const env: Record<string, string> = { BOROS_VOLUME_MOUNT: o.mount };
  if (o.image) env.BOROS_VOLUME_IMAGE = o.image;
  return plist(`  <key>Label</key><string>${VOLUME_LABEL}</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>${xml(o.script)}</string></array>
  <key>RunAtLoad</key><true/>
  <key>StartOnMount</key><true/>
  <key>EnvironmentVariables</key><dict>${envDict(env)}</dict>
  <key>StandardOutPath</key><string>${xml(join(o.logs, "boros-volume.log"))}</string>
  <key>StandardErrorPath</key><string>${xml(join(o.logs, "boros-volume.log"))}</string>`);
}

/** The disk image mounted at `mount`, from the output of `hdiutil info`; null when no image is mounted there. */
export function imageForMount(hdiutilInfo: string, mount: string): string | null {
  for (const block of hdiutilInfo.split(/^=+$/m)) {
    const image = block.match(/^image-path\s*:\s*(.+)$/m)?.[1]?.trim();
    const mounted = block.split("\n").some((line) => line.split("\t").at(-1)?.trim() === mount);
    if (image && mounted) return image;
  }
  return null;
}

/** A string from a launchd plist's EnvironmentVariables, as `heartPlist` writes it; null when absent. */
export function plistEnv(plistXml: string, key: string): string | null {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const value = plistXml.match(new RegExp(`<key>${escaped}</key>\\s*<string>([^<]*)</string>`))?.[1];
  if (value === undefined) return null;
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
}
