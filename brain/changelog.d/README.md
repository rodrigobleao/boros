# Brain changelog fragments

Every brain change adds its entries here as one file named after its card (`HEART-106.md`), never by editing
`brain/CHANGELOG.md`: cards running at once never conflict on the changelog. A file holds Keep a Changelog
sections (`### Added`, `Changed`, `Deprecated`, `Removed`, `Renamed`, `Fixed`, `Security`) with bullets; a bullet's
further lines are indented by two spaces.

- `node scripts/changelog.mjs check` validates the fragments (`pnpm lint` runs it).
- `node scripts/changelog.mjs preview` prints the unreleased section they make.
- `node scripts/changelog.mjs release <x.y.z> [YYYY-MM-DD]` writes that section to `brain/CHANGELOG.md` as the new
  version and removes the fragments it released. The brain version is the newest version there.
