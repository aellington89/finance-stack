import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The color contrast model the unit tests share: theme tokens read from
 * globals.css, and their WCAG 2.x ratio in 8-bit sRGB (Issue #362, Issue #657).
 *
 * It's a model, and axe in a real browser is the authority. The "contrast
 * model" cases in unit/components/destructive-contrast.test.ts pin it to axe's
 * live readings, so change the math here only with those passing.
 */

export type Rgb = readonly [number, number, number];
export type Oklch = readonly [l: number, c: number, h: number];

// --- color math ------------------------------------------------------------

/** OKLCH → 8-bit sRGB, via OKLab (Björn Ottosson's matrices), clipped to gamut. */
export function oklchToRgb([l, c, h]: Oklch): Rgb {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const lms = [
    l + 0.3963377774 * a + 0.2158037573 * b,
    l - 0.1055613458 * a - 0.0638541728 * b,
    l - 0.0894841775 * a - 1.291485548 * b,
  ].map((v) => v ** 3);
  const linear = [
    4.0767416621 * lms[0] - 3.3077115913 * lms[1] + 0.2309699292 * lms[2],
    -1.2684380046 * lms[0] + 2.6097574011 * lms[1] - 0.3413193965 * lms[2],
    -0.0041960863 * lms[0] - 0.7034186147 * lms[1] + 1.707614701 * lms[2],
  ];
  const [r, g, bl] = linear.map((v) => {
    const x = Math.min(1, Math.max(0, v));
    const encoded = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
    return Math.round(255 * encoded);
  });
  return [r, g, bl];
}

/** `#rrggbb` → 8-bit sRGB. */
export function hexToRgb(hex: string): Rgb {
  const digits = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!digits) throw new Error(`\`${hex}\` isn't a six-digit hex color`);
  return [parseInt(digits[1], 16), parseInt(digits[2], 16), parseInt(digits[3], 16)];
}

export function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// --- reading the real source -----------------------------------------------

const globalsCss = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../../app/globals.css"),
  "utf8",
);

export function themeBlock(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`^${escaped}\\s*\\{([^}]*)\\}`, "m").exec(globalsCss);
  if (!match) throw new Error(`globals.css has no top-level \`${selector} { … }\` block`);
  return match[1];
}

export function token(block: string, name: string): Oklch {
  const match = new RegExp(`--${name}:\\s*([^;]+);`).exec(block);
  if (!match) throw new Error(`--${name} is not declared in this theme block`);
  const value = match[1].trim();
  // Plain oklch(L C H) only, since that is all oklchToRgb() converts: an alpha
  // needs compositing first, and hex or hsl a reader of its own. Refused rather
  // than guessed at.
  const parts = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/.exec(value);
  if (!parts) throw new Error(`--${name} is \`${value}\`, not a plain oklch(L C H)`);
  return [Number(parts[1]), Number(parts[2]), Number(parts[3])];
}
