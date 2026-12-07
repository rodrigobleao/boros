// Renders every PNG icon from the SVG sources in scripts/icons/: `pnpm --filter @boros/ui icons`.
//
// A small rasteriser instead of an image library, so the icons need no dependency or system tool. It reads only
// what the sources use: <path> with absolute M, L and Z commands and <circle>, each with a #rrggbb fill.
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

export const ICONS = [
  { source: "icon.svg", size: 192, out: "icon-192.png" },
  { source: "icon.svg", size: 512, out: "icon-512.png" },
  { source: "maskable.svg", size: 192, out: "maskable-192.png" },
  { source: "maskable.svg", size: 512, out: "maskable-512.png" },
  // iOS paints transparency black and rounds the corners itself, so it takes the full square.
  { source: "maskable.svg", size: 180, out: "apple-touch-icon.png" },
  { source: "monochrome.svg", size: 192, out: "monochrome-192.png" },
];

/** Sub-rows per pixel row; horizontal coverage is exact. */
const SAMPLES = 8;
const CIRCLE_POINTS = 96;

export function parseSvg(svg) {
  const markup = svg.replace(/<!--[\s\S]*?-->|<title>[\s\S]*?<\/title>/g, "");
  const size = Number(markup.match(/<svg[^>]*\bviewBox="0 0 (\d+) \1"/)?.[1]);
  if (!size) throw new Error('icon source needs a square viewBox="0 0 N N"');
  const shapes = [];
  for (const [, tag, attributes] of markup.matchAll(/<([a-z]+)\b([^>]*?)\/?>/gi)) {
    if (tag === "svg") continue;
    const attr = Object.fromEntries([...attributes.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    if (tag !== "path" && tag !== "circle") throw new Error(`unsupported element <${tag}> in icon source`);
    if (!/^#[0-9a-f]{6}$/i.test(attr.fill ?? "")) throw new Error(`<${tag}> needs a #rrggbb fill`);
    shapes.push({
      kind: attr.class,
      fill: attr.fill,
      rule: attr["fill-rule"] ?? "nonzero",
      rings: tag === "path" ? pathRings(attr.d) : [circleRing(attr)],
    });
  }
  return { size, shapes };
}

function pathRings(d) {
  if (!d || /[^MLZ\d\s.,-]/.test(d)) throw new Error("paths may only use absolute M, L and Z commands");
  return d
    .split("M")
    .filter((part) => part.trim())
    .map((part) => {
      const n = part.match(/-?\d+(\.\d+)?/g)?.map(Number) ?? [];
      return Array.from({ length: n.length / 2 }, (_, i) => [n[i * 2], n[i * 2 + 1]]);
    });
}

function circleRing({ cx, cy, r }) {
  // A polygon around the circle's own radius: close enough at 512 px, and never outside the circle.
  return Array.from({ length: CIRCLE_POINTS }, (_, i) => {
    const a = (i / CIRCLE_POINTS) * 2 * Math.PI;
    return [Number(cx) + Number(r) * Math.cos(a), Number(cy) + Number(r) * Math.sin(a)];
  });
}

/** How much of each pixel the shape covers, from 0 to 1. */
function coverage({ rings, rule }, scale, size) {
  const cover = new Float64Array(size * size);
  const edges = rings.flatMap((ring) =>
    ring.map(([x, y], i) => {
      const [nx, ny] = ring[(i + 1) % ring.length];
      return [x * scale, y * scale, nx * scale, ny * scale];
    }),
  );
  // Each edge is listed only on the sub-rows it crosses, which keeps a 512 px render well under a second.
  const crossings = Array.from({ length: size * SAMPLES }, () => []);
  for (const [x0, y0, x1, y1] of edges) {
    const first = Math.max(0, Math.ceil(Math.min(y0, y1) * SAMPLES - 0.5));
    const end = Math.min(size * SAMPLES, Math.ceil(Math.max(y0, y1) * SAMPLES - 0.5));
    for (let sub = first; sub < end; sub++) {
      const y = (sub + 0.5) / SAMPLES;
      crossings[sub].push([x0 + ((y - y0) / (y1 - y0)) * (x1 - x0), y1 > y0 ? 1 : -1]);
    }
  }
  for (const [sub, hits] of crossings.entries()) {
    const row = Math.floor(sub / SAMPLES) * size;
    hits.sort((a, b) => a[0] - b[0]);
    let winding = 0;
    for (let i = 0; i < hits.length - 1; i++) {
      winding += hits[i][1];
      if (rule === "evenodd" ? winding % 2 === 0 : winding === 0) continue;
      const from = Math.max(0, hits[i][0]);
      const to = Math.min(size, hits[i + 1][0]);
      for (let x = Math.floor(from); x < to; x++) {
        cover[row + x] += (Math.min(to, x + 1) - Math.max(from, x)) / SAMPLES;
      }
    }
  }
  return cover;
}

export function renderSvg(svg, size) {
  const { size: viewBox, shapes } = parseSvg(svg);
  const rgba = new Float64Array(size * size * 4);
  for (const shape of shapes) {
    const colour = [1, 3, 5].map((i) => Number.parseInt(shape.fill.slice(i, i + 2), 16));
    const cover = coverage(shape, size / viewBox, size);
    for (let p = 0; p < cover.length; p++) {
      const alpha = Math.min(1, cover[p]);
      if (alpha === 0) continue;
      const under = rgba[p * 4 + 3] * (1 - alpha);
      const out = alpha + under;
      for (let c = 0; c < 3; c++) rgba[p * 4 + c] = (colour[c] * alpha + rgba[p * 4 + c] * under) / out;
      rgba[p * 4 + 3] = out;
    }
  }
  return encodePng(rgba, size);
}

function encodePng(rgba, size) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8); // 8 bits, RGBA, no interlace
  const rows = Buffer.alloc(size * (size * 4 + 1)); // each row starts with filter type 0
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size * 4; x++) {
      const value = rgba[y * size * 4 + x];
      rows[y * (size * 4 + 1) + 1 + x] = Math.round(x % 4 === 3 ? value * 255 : value);
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const frame = Buffer.alloc(body.length + 8);
  frame.writeUInt32BE(data.length, 0);
  body.copy(frame, 4);
  frame.writeUInt32BE(crc32(body), body.length + 4);
  return frame;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, byte) => {
  let crc = byte;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  return crc >>> 0;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ui = fileURLToPath(new URL("..", import.meta.url));
  for (const { source, size, out } of ICONS) {
    const svg = readFileSync(join(ui, "scripts/icons", source), "utf8");
    writeFileSync(join(ui, "public", out), renderSvg(svg, size));
    console.log(`public/${out} (${size}x${size}) from scripts/icons/${source}`);
  }
}
