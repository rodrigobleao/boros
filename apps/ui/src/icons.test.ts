import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { ICONS, parseSvg, renderSvg } from "../scripts/render-icons.mjs";
import { manifest } from "../vite.config";

const ui = join(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(ui, path), "utf8");
const png = (path: string) => readFileSync(join(ui, "public", path));

const SOURCES = [
  "scripts/icons/icon.svg",
  "scripts/icons/maskable.svg",
  "scripts/icons/monochrome.svg",
  "public/logo.svg",
  "public/favicon.svg",
];

/** Width and height from the IHDR chunk, which always follows the 8-byte signature. */
function pngSize(file: Buffer): string {
  expect(file.toString("ascii", 12, 16)).toBe("IHDR");
  return `${file.readUInt32BE(16)}x${file.readUInt32BE(20)}`;
}

function pixels(file: Buffer): Buffer {
  const data: Buffer[] = [];
  for (let at = 8; at < file.length; at += file.readUInt32BE(at) + 12) {
    if (file.toString("ascii", at + 4, at + 8) === "IDAT") {
      data.push(file.subarray(at + 8, at + 8 + file.readUInt32BE(at)));
    }
  }
  return inflateSync(Buffer.concat(data));
}

const count = (svg: string, kind: string) => svg.match(new RegExp(`class="${kind}[ "]`, "g"))?.length ?? 0;

describe("manifest icons", () => {
  const entries = manifest.icons.map((i) => `${i.purpose} ${i.sizes}`);

  it("lists separate any and maskable icons at 192 and 512, and a monochrome one", () => {
    expect(entries).toEqual(
      expect.arrayContaining(["any 192x192", "any 512x512", "maskable 192x192", "maskable 512x512"]),
    );
    expect(manifest.icons.some((i) => i.purpose === "monochrome")).toBe(true);
  });

  it("never combines the any and maskable purposes", () => {
    for (const icon of manifest.icons) expect(["any", "maskable", "monochrome"]).toContain(icon.purpose);
    expect(new Set(manifest.icons.map((i) => i.src)).size).toBe(manifest.icons.length);
  });
});

describe("referenced PNGs", () => {
  it("have the size the manifest declares", () => {
    for (const icon of manifest.icons) expect(pngSize(png(icon.src)), icon.src).toBe(icon.sizes);
  });

  it("have a 180x180 apple-touch-icon", () => {
    const refs = [...read("index.html").matchAll(/href="(\/[^"]+\.png)"/g)].map((m) => m[1] as string);
    expect(refs).toEqual(["/apple-touch-icon.png"]);
    expect(pngSize(png("apple-touch-icon.png"))).toBe("180x180");
  });

  it("have the size in their name when the service worker uses them", () => {
    const refs = [...read("src/sw.ts").matchAll(/"(\/[^"]+\.png)"/g)].map((m) => m[1] as string);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      const size = ref.match(/-(\d+)\.png$/)?.[1];
      expect(pngSize(png(ref)), ref).toBe(`${size}x${size}`);
    }
  });

  // Rendering every icon is CPU-bound and passes the default 5 s when `pnpm check` runs other suites in parallel.
  it("are what the render script produces from the SVG sources", { timeout: 30_000 }, () => {
    for (const { source, size, out } of ICONS) {
      const expected = pixels(renderSvg(read(`scripts/icons/${source}`), size));
      expect(pixels(png(out)).equals(expected), out).toBe(true);
    }
  });

  it("are all produced by the render script", () => {
    const outputs = ICONS.map((i) => `/${i.out}`);
    for (const icon of manifest.icons) expect(outputs).toContain(icon.src);
    expect(outputs).toContain("/apple-touch-icon.png");
    expect(JSON.parse(read("package.json")).scripts.icons).toBe("node scripts/render-icons.mjs");
  });
});

describe("icon artwork", () => {
  it("keeps the whole maskable snake inside the safe circle", () => {
    const { size, shapes } = parseSvg(read("scripts/icons/maskable.svg"));
    const [background, ...snake] = shapes;
    expect(background?.fill).toBe("#232136");
    expect(background?.rings).toEqual([
      [
        [0, 0],
        [size, 0],
        [size, size],
        [0, size],
      ],
    ]);
    expect(snake.some((s) => s.kind === "rattle")).toBe(true);
    const reach = snake
      .flatMap((s) => s.rings.flat())
      .map(([x, y]) => Math.hypot(x - size / 2, y - size / 2));
    expect(Math.max(...reach)).toBeLessThanOrEqual(size * 0.4);
  });

  it.each(["icon.svg", "maskable.svg"])("gives %s spots and several rattle segments", (source) => {
    const svg = read(`scripts/icons/${source}`);
    expect(count(svg, "spot")).toBeGreaterThanOrEqual(5);
    expect(count(svg, "rattle")).toBeGreaterThanOrEqual(3);
  });

  it.each(["logo.svg", "favicon.svg"])("simplifies %s to no spots and one rattle block", (source) => {
    const svg = read(`public/${source}`);
    expect(count(svg, "spot")).toBe(0);
    expect(count(svg, "rattle")).toBe(1);
  });

  it("switches the favicon colours with the system colour scheme", () => {
    const [light, dark] = read("public/favicon.svg").split("@media (prefers-color-scheme: dark)");
    for (const kind of ["body", "rattle"]) {
      const fill = new RegExp(`\\.${kind}\\s*\\{\\s*fill:\\s*(#[0-9a-f]{6})`);
      const before = light?.match(fill)?.[1];
      const after = dark?.match(fill)?.[1];
      expect(before, kind).toBeDefined();
      expect(after, kind).toBeDefined();
      expect(before, kind).not.toBe(after);
    }
  });

  it("uses only colours of the scheme", () => {
    const scheme = new Set(read("src/themes/rose-pine-moon.css").match(/#[0-9a-f]{6}\b/gi));
    for (const source of SOURCES) {
      const svg = read(source);
      const used = svg.match(/#[0-9a-f]{3,8}\b/gi) ?? [];
      expect(used.length, source).toBeGreaterThan(0);
      expect(
        used.filter((c) => !scheme.has(c)),
        source,
      ).toEqual([]);
      expect(svg, source).not.toMatch(/\b(rgb|hsl|oklch)a?\(|(fill|stroke)[=:]\s*"?(?!#|none)[a-z]/i);
    }
  });
});

describe("app wiring", () => {
  it("uses the favicon SVG in the page and the coiling logo in the header", () => {
    expect(read("index.html")).toContain('<link rel="icon" type="image/svg+xml" href="/favicon.svg" />');
    expect(read("src/components/Shell.tsx")).toMatch(/src="\/logo\.svg".*active && "coiling"/);
  });

  it("badges push notifications with the monochrome icon", () => {
    const mono = manifest.icons.find((i) => i.purpose === "monochrome");
    expect(read("src/sw.ts")).toContain(`badge: "${mono?.src}"`);
  });
});
