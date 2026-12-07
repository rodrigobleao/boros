export const ICONS: { source: string; size: number; out: string }[];

export function parseSvg(svg: string): {
  size: number;
  shapes: { kind: string | undefined; fill: string; rule: string; rings: [number, number][][] }[];
};

export function renderSvg(svg: string, size: number): Buffer;
