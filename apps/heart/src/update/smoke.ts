/**
 * Run by the updater in a separate process before boros restarts into new code: every module of the heart must
 * load and the settings (defaults plus the user's) must be valid. Starts nothing.
 */
const main = await import("../main");
const { borosPaths } = await import("../paths");
const { SettingsStore, settingsPaths } = await import("../settings/store");
if (typeof main.startHeart !== "function") throw new Error("main.ts does not export startHeart");
const paths = borosPaths();
new SettingsStore(settingsPaths(paths.settingsRepo, paths.brain)).get();
console.log("smoke ok");

export {};
