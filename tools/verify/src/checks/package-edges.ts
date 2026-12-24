import { z } from "zod";
import type { Finding } from "../finding.ts";
import type { ImportOfFile } from "./imports.ts";

export type Manifest = Readonly<{ path: string; text: string }>;

const MANIFEST_FILE = "/package.json";
const MANIFEST_OF_A_PACKAGE = /^(?:packages\/(?:adapters\/)?[^/]+|tools\/[^/]+)\/package\.json$/;
const PREFIX_OF_A_PACKAGE_OF_BOROS = "@boros/";
const KERNEL = "@boros/kernel";
const APPLICATION = "@boros/application";
const JOBS = "@boros/jobs";
const ZOD = "zod";
const TEST_TOOLS_OF_THE_ROOT = new Set(["vitest", "fast-check"]);
const FILE_OF_CASES = /(?:\.test\.ts$|\/testing\/)/;
const SPECIFIER_OF_A_TESTING_ENTRY = /(?:^|\/)testing(?:\/|$)|\.test(?:\.ts)?$/;
const SPECIFIER_OF_A_FILE = /^\.{1,2}\//;
const PREFIX_OF_A_BUILT_IN_MODULE = "node:";
const SCOPE_SIGN = "@";
const SEPARATOR = "/";
const SEGMENTS_OF_A_SCOPED_NAME = 2;
const FOLDER_OF_THE_PACKAGE_THAT_WIRES_ALL = "packages/cli";
const FOLDER_OF_THE_TOOLS = /^tools\/[^/]+$/;

type Layer = Readonly<{
  folder: RegExp;
  mayDependOn: (dependency: string, namesOfTheTools: ReadonlySet<string | undefined>) => boolean;
  knows: string;
  fix: string;
}>;

const isOfBoros = (dependency: string) => dependency.startsWith(PREFIX_OF_A_PACKAGE_OF_BOROS);

const LAYERS: readonly Layer[] = [
  {
    folder: /^packages\/kernel$/,
    mayDependOn: (dependency) => dependency === ZOD,
    knows: "The kernel knows zod and its own files, and no other package.",
    fix: "Take the value as a parameter, or move the work that needs it to an adapter.",
  },
  {
    folder: /^packages\/(?:application|jobs)$/,
    mayDependOn: (dependency) => [KERNEL, ZOD].includes(dependency),
    knows: "The application and the jobs know the kernel and zod, and no other package.",
    fix: "Reach the world through a port of the application, and let an adapter implement it.",
  },
  {
    folder: /^packages\/api$/,
    mayDependOn: (dependency) => [KERNEL, APPLICATION, ZOD].includes(dependency),
    knows: "The API knows the application, the kernel and zod, and no other package.",
    fix: "Call the front of the application, and let packages/cli wire the adapter behind it.",
  },
  {
    folder: /^packages\/adapters\/[^/]+$/,
    mayDependOn: (dependency) => !isOfBoros(dependency) || [KERNEL, APPLICATION, JOBS].includes(dependency),
    knows: "An adapter knows the application, the kernel, the jobs and its own vendor, and no other adapter.",
    fix: "Reach it through a port of the application, and let packages/cli wire the two.",
  },
  {
    folder: FOLDER_OF_THE_TOOLS,
    mayDependOn: (dependency, namesOfTheTools) =>
      !isOfBoros(dependency) || dependency === KERNEL || namesOfTheTools.has(dependency),
    knows: "A tool knows the kernel and the other tools, and no other package of boros.",
    fix: "Read the files of the repository instead, as the other tools do.",
  },
];

const DependenciesSchema = z.record(z.string(), z.unknown()).optional();

const ManifestSchema = z.object({
  name: z.string().optional(),
  dependencies: DependenciesSchema,
  devDependencies: DependenciesSchema,
  peerDependencies: DependenciesSchema,
  optionalDependencies: DependenciesSchema,
});

type PackageOfBoros = Readonly<{
  folder: string;
  manifestPath: string;
  name: string | undefined;
  declared: string[];
}>;

export function isManifestOfAPackage(path: string): boolean {
  return MANIFEST_OF_A_PACKAGE.test(path);
}

function packageOfManifest(manifest: Manifest): PackageOfBoros {
  const read = ManifestSchema.parse(JSON.parse(manifest.text));
  return {
    folder: manifest.path.slice(0, -MANIFEST_FILE.length),
    manifestPath: manifest.path,
    name: read.name,
    declared: [
      read.dependencies,
      read.devDependencies,
      read.peerDependencies,
      read.optionalDependencies,
    ].flatMap((dependencies) => Object.keys(dependencies ?? {})),
  };
}

function edgeFindings(
  packageOfBoros: PackageOfBoros,
  namesOfTheTools: ReadonlySet<string | undefined>,
): Finding[] {
  if (packageOfBoros.folder === FOLDER_OF_THE_PACKAGE_THAT_WIRES_ALL) return [];
  const layer = LAYERS.find((candidate) => candidate.folder.test(packageOfBoros.folder));
  if (layer === undefined) {
    return [
      {
        rule: "boros/package-edge",
        where: packageOfBoros.manifestPath,
        problem: `${packageOfBoros.folder} is a package of no layer, so nothing says what it may depend on.`,
        fix: "Put the package in a folder of a layer: packages/adapters/<name> for an adapter, tools/<name> for a tool. A new layer is added to the table of tools/verify/src/checks/package-edges.ts.",
      },
    ];
  }
  return packageOfBoros.declared
    .filter((dependency) => !layer.mayDependOn(dependency, namesOfTheTools))
    .map((dependency) => ({
      rule: "boros/package-edge",
      where: packageOfBoros.manifestPath,
      problem: `It depends on ${dependency}. ${layer.knows}`,
      fix: layer.fix,
    }));
}

function nameOfImportedPackage(specifier: string): string {
  const segments = specifier.split(SEPARATOR);
  const segmentsOfName = specifier.startsWith(SCOPE_SIGN) ? SEGMENTS_OF_A_SCOPED_NAME : 1;
  return segments.slice(0, segmentsOfName).join(SEPARATOR);
}

function importFindings(anImport: ImportOfFile, packageOfBoros: PackageOfBoros): Finding[] {
  const where = `${anImport.path}:${anImport.line}`;
  const isFileOfCases = FILE_OF_CASES.test(anImport.path);
  if (!isFileOfCases && SPECIFIER_OF_A_TESTING_ENTRY.test(anImport.specifier)) {
    return [
      {
        rule: "boros/package-edge",
        where,
        problem: `It imports ${anImport.specifier}, which is made for tests, and it is not a test.`,
        fix: "Import what the code needs from the entry of the package, or move the import into a test or a testing folder.",
      },
    ];
  }
  const isFromThisPackage =
    SPECIFIER_OF_A_FILE.test(anImport.specifier) ||
    anImport.specifier.startsWith(PREFIX_OF_A_BUILT_IN_MODULE);
  const name = nameOfImportedPackage(anImport.specifier);
  const isLetThrough =
    isFromThisPackage ||
    name === packageOfBoros.name ||
    packageOfBoros.declared.includes(name) ||
    (isFileOfCases && TEST_TOOLS_OF_THE_ROOT.has(name));
  if (isLetThrough) return [];
  return [
    {
      rule: "boros/package-edge",
      where,
      problem: `It imports ${name}, which ${packageOfBoros.manifestPath} does not declare.`,
      fix: "Declare it in the dependencies of the package when its layer may depend on it, or reach it through a port of the application.",
    },
  ];
}

function packageThatHoldsFile(path: string, packages: readonly PackageOfBoros[]): PackageOfBoros | undefined {
  return packages.find((candidate) => path.startsWith(`${candidate.folder}${SEPARATOR}`));
}

/** What each package depends on, against what its layer may, and what each file of a package imports. */
export function packageEdgeFindings(
  manifests: readonly Manifest[],
  imports: readonly ImportOfFile[],
): Finding[] {
  const packages = manifests.map(packageOfManifest);
  const namesOfTheTools = new Set(
    packages.filter((candidate) => FOLDER_OF_THE_TOOLS.test(candidate.folder)).map(({ name }) => name),
  );
  return [
    ...packages.flatMap((packageOfBoros) => edgeFindings(packageOfBoros, namesOfTheTools)),
    ...imports.flatMap((anImport) => {
      const packageOfBoros = packageThatHoldsFile(anImport.path, packages);
      return packageOfBoros === undefined ? [] : importFindings(anImport, packageOfBoros);
    }),
  ];
}
