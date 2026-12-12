### Changed
- Defaults: one file per settings section in `brain/defaults.d/<section>.yaml`, the source the heart reads, with its
  schema in `packages/shared/src/settings/<section>.ts` (ADR 0080). `brain/defaults.yaml` stays as the sections
  assembled in one file, kept equal by a test.
- Defaults: `scheduler.mergeablePaths` accepts `<repo>:<glob>` and lists boros's two settings registries
  (`boros:packages/shared/src/settings.ts`, `boros:brain/defaults.yaml`); `scope.projects.boros` adds
  `packages/shared/src/settings/**` and `brain/defaults.d/**`.
