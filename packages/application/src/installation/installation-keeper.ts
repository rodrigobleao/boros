import type { InstallationRecordKeeper } from "./installation.ts";
import type { PlacesKeeper } from "./kept-places.ts";

export type InstallationKeeper = InstallationRecordKeeper & PlacesKeeper;
