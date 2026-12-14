import { z } from 'zod';
import {
  compileColorCurvesInto,
  compileHslInto,
  createColorCurves,
  createHslSettings,
  curvesSchema,
  hslSchema,
  isIdentityCurve,
  isNeutralHsl,
} from './advanced-color.js';
import { described } from './described.js';

export const colorSchema = z
  .object({
    temperature: described(z.number().min(-2).max(2), 'White balance, neutral 0: positive warms, negative cools.'),
    tint: described(z.number().min(-1).max(1), 'Neutral 0: positive adds magenta, negative adds green.'),
    shadowTint: described(
      z.number().min(-1).max(1),
      'Tint of the dark tones only, neutral 0: positive adds magenta, negative adds green.',
    ),
    exposure: described(z.number().min(-3).max(3), 'Exposure in stops, neutral 0.'),
    brightness: described(z.number().min(-0.5).max(0.5), 'Neutral 0: raises or lowers the midtones.'),
    contrast: described(z.number().min(0).max(2), 'Neutral 1: above 1 deepens shadows and brightens highlights.'),
    hue: described(z.number().min(-180).max(180), 'Hue rotation in degrees, neutral 0.'),
    saturation: described(z.number().min(0).max(2), 'Color intensity, neutral 1; 0 is grayscale.'),
    vibrance: described(z.number().min(-1).max(2), 'Neutral 0: raises muted colors more than strong ones.'),
    highlights: described(z.number().min(-1).max(1), 'Neutral 0: brightens or (negative) darkens bright areas.'),
    shadows: described(z.number().min(-1).max(1), 'Neutral 0: opens or (negative) deepens dark areas.'),
    whites: described(z.number().min(-1).max(1), 'White point, neutral 0: lower dims the brightest tones.'),
    blacks: described(
      z.number().min(-1).max(1),
      'Black point, neutral 0: lower crushes dark tones, higher lifts them to a matte look.',
    ),
    hdr: described(
      z.number().min(0).max(1),
      'Neutral 0: local tone mapping that opens shadows and recovers highlights.',
    ),
    localContrast: described(
      z.number().min(-1).max(1),
      'Neutral 0: strengthens or (negative) flattens detail against its surroundings.',
    ),
    hsl: described(
      hslSchema,
      'Static adjustments of eight color ranges: hue shift, saturation and lightness change; all 0 is neutral.',
    ),
    curves: described(
      curvesSchema,
      'Static tone curves on encoded values, master first, then red, green and blue: each 2–16 control nodes with inputs ascending from 0 to 1; identity is (0,0), (0.5,0.5), (1,1).',
    ),
  })
  .strict();

export type ColorSettings = z.infer<typeof colorSchema>;
export type RGB = readonly [number, number, number];
export function createColorSettings(): ColorSettings {
  return {
    temperature: 0,
    tint: 0,
    shadowTint: 0,
    exposure: 0,
    brightness: 0,
    contrast: 1,
    hue: 0,
    saturation: 1,
    vibrance: 0,
    highlights: 0,
    shadows: 0,
    whites: 0,
    blacks: 0,
    hdr: 0,
    localContrast: 0,
    hsl: createHslSettings(),
    curves: createColorCurves(),
  };
}
const neutral = createColorSettings();
for (const band of Object.values(neutral.hsl)) Object.freeze(band);
for (const curve of Object.values(neutral.curves)) {
  curve.forEach(Object.freeze);
  Object.freeze(curve);
}
Object.freeze(neutral.hsl);
Object.freeze(neutral.curves);
export const NEUTRAL_COLOR: Readonly<ColorSettings> = Object.freeze(neutral);

export const COLOR_CONTROLS = [
  { key: 'temperature', label: 'Temperature', min: -2, max: 2, step: 0.01, unit: '' },
  { key: 'tint', label: 'Tint', min: -1, max: 1, step: 0.01, unit: '' },
  { key: 'shadowTint', label: 'Shadow tint', min: -1, max: 1, step: 0.01, unit: '' },
  { key: 'exposure', label: 'Exposure', min: -3, max: 3, step: 0.01, unit: 'EV' },
  { key: 'brightness', label: 'Brightness', min: -0.5, max: 0.5, step: 0.005, unit: '' },
  { key: 'contrast', label: 'Contrast', min: 0, max: 2, step: 0.01, unit: '×' },
  { key: 'hue', label: 'Hue', min: -180, max: 180, step: 1, unit: '°' },
  { key: 'saturation', label: 'Saturation', min: 0, max: 2, step: 0.01, unit: '×' },
  { key: 'vibrance', label: 'Vibrance', min: -1, max: 2, step: 0.01, unit: '' },
  { key: 'highlights', label: 'Highlights', min: -1, max: 1, step: 0.01, unit: '' },
  { key: 'shadows', label: 'Shadows', min: -1, max: 1, step: 0.01, unit: '' },
  { key: 'whites', label: 'Whites', min: -1, max: 1, step: 0.01, unit: '' },
  { key: 'blacks', label: 'Blacks', min: -1, max: 1, step: 0.01, unit: '' },
  { key: 'hdr', label: 'HDR', min: 0, max: 1, step: 0.01, unit: '' },
  { key: 'localContrast', label: 'Local contrast', min: -1, max: 1, step: 0.01, unit: '' },
] as const;
export type ScalarColorSetting = (typeof COLOR_CONTROLS)[number]['key'];
/** Only the scalar numeric channels, never static structured settings. */
export function scalarColorValues(settings: ColorSettings): Record<ScalarColorSetting, number> {
  return Object.fromEntries(COLOR_CONTROLS.map(({ key }) => [key, settings[key]])) as Record<
    ScalarColorSetting,
    number
  >;
}

export function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

// Rounded BT.709 constants with a continuous join, including a neutral round-trip.
export const BT709_ALPHA = 1.09929682680944;
export const BT709_BETA = 0.018053968510807;
export function decode709(value: number): number {
  return value < 4.5 * BT709_BETA ? value / 4.5 : ((value + BT709_ALPHA - 1) / BT709_ALPHA) ** (1 / 0.45);
}
export function encode709(value: number): number {
  return value < BT709_BETA ? 4.5 * value : BT709_ALPHA * value ** 0.45 - (BT709_ALPHA - 1);
}

/** Normalized SDR axes, preserving neutral-white linear luminance before clipping. */
export function temperatureTintGains(settings: Pick<ColorSettings, 'temperature' | 'tint'>): RGB {
  const { temperature, tint } = settings;
  const red = 2 ** (temperature / 2 + tint / 4);
  const green = 2 ** (-tint / 4);
  const blue = 2 ** (-temperature / 2 + tint / 4);
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  return [red / luminance, green / luminance, blue / luminance];
}

/** Encoded luma below which Shadow tint applies whole, and from which it no longer applies, by a smoothstep between. */
export const SHADOW_TINT_RANGE = [0.2, 0.6] as const;
/** The share of Shadow tint at encoded luma `v`: 1 in the shadows, including the shade of a sunny scene, 0 in the light. */
export function shadowTintWeight(v: number): number {
  const [full, none] = SHADOW_TINT_RANGE;
  const t = clamp01((v - full) / (none - full));
  return 1 - t * t * (3 - 2 * t);
}

/** Authoritative SDR transform. See docs/COLOR_AND_TIMING.md; no FFmpeg eq approximation. */
export function gradePixel(rgb: RGB, settings: ColorSettings): RGB {
  return compilePixelGrade(settings)(rgb);
}
/** Exact frame-owned grade; cache only bounded settings/functions, never pixels. */
export function compilePixelGrade(settings: ColorSettings): (rgb: RGB) => RGB {
  if (isNeutralScalarColor(settings) && isNeutralAdvancedColor(settings)) return (rgb) => rgb;
  const grade = compileGradeInto(settings);
  const triple = new Float64Array(3);
  return (rgb) => {
    triple.set(rgb);
    grade.encoded(triple);
    return [triple[0]!, triple[1]!, triple[2]!];
  };
}
export interface PixelGrade {
  /** Grade an encoded triple in place. */
  encoded(rgb: Float64Array): void;
  /** Identical to encoded() on code / 255, with the per-code BT.709 decode tabulated. */
  bytes(red: number, green: number, blue: number, out: Float64Array): void;
}
const DECODED_BYTES = Float64Array.from({ length: 256 }, (_, code) => decode709(clamp01(code / 255)));
/** The same grade on a reusable triple, for per-pixel native work. */
export function compileGradeInto(settings: ColorSettings): PixelGrade {
  const scalar = isNeutralScalarColor(settings) ? null : compileScalarGrade(settings);
  const hsl = compileHslInto(settings.hsl);
  const curves = compileColorCurvesInto(settings.curves);
  return {
    encoded(rgb) {
      if (scalar) scalar(decode709(clamp01(rgb[0]!)), decode709(clamp01(rgb[1]!)), decode709(clamp01(rgb[2]!)), rgb);
      hsl?.(rgb);
      curves?.(rgb);
    },
    bytes(red, green, blue, out) {
      if (scalar) scalar(DECODED_BYTES[red]!, DECODED_BYTES[green]!, DECODED_BYTES[blue]!, out);
      else {
        out[0] = red / 255;
        out[1] = green / 255;
        out[2] = blue / 255;
      }
      hsl?.(out);
      curves?.(out);
    },
  };
}
/** Local tone settings run in the neighborhood stage before grading (src/shared/detail.ts), not in the per-pixel grade. */
export const LOCAL_TONE_SETTINGS = ['shadows', 'highlights', 'hdr', 'localContrast'] as const;
export type LocalToneSetting = (typeof LOCAL_TONE_SETTINGS)[number];
export function isNeutralLocalTone(settings: Pick<ColorSettings, LocalToneSetting>): boolean {
  return LOCAL_TONE_SETTINGS.every((key) => settings[key] === 0);
}
const localToneSettings: ReadonlySet<string> = new Set(LOCAL_TONE_SETTINGS);
export function isNeutralScalarColor(settings: ColorSettings): boolean {
  return COLOR_CONTROLS.every(({ key }) => localToneSettings.has(key) || settings[key] === NEUTRAL_COLOR[key]);
}
/** Scalar SDR stages from decoded linear input to an encoded triple. */
function compileScalarGrade(
  settings: ColorSettings,
): (linearRed: number, linearGreen: number, linearBlue: number, out: Float64Array) => void {
  const [redGain, greenGain, blueGain] = temperatureTintGains(settings);
  const exposure = 2 ** settings.exposure;
  const { contrast, brightness, saturation, vibrance, whites, blacks, shadowTint } = settings;
  const tonal = contrast !== 1 || brightness !== 0 || whites !== 0 || blacks !== 0;
  const blackGain = blacks < 0 ? 0 : (2 - contrast) * (1 + 2 * brightness);
  const angle = (settings.hue * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return (linearRed, linearGreen, linearBlue, out) => {
    let baseRed = linearRed * redGain * exposure;
    let baseGreen = linearGreen * greenGain * exposure;
    let baseBlue = linearBlue * blueGain * exposure;
    const y = clamp01(0.2126 * baseRed + 0.7152 * baseGreen + 0.0722 * baseBlue);
    if (shadowTint !== 0) {
      // Green against red and blue, normalized like Temperature/Tint: a gray keeps its luminance.
      const magenta = 2 ** ((shadowTint * shadowTintWeight(encode709(y))) / 4);
      const green = 1 / magenta;
      const luminance = (0.2126 + 0.0722) * magenta + 0.7152 * green;
      baseRed *= magenta / luminance;
      baseGreen *= green / luminance;
      baseBlue *= magenta / luminance;
    }
    let gain = 1;
    let lift = 0;
    if (tonal) {
      let toned = toneCurve(encode709(y), settings);
      if (blacks < 0) toned = Math.max(0, blacksCurve(toned, blacks));
      gain = y > 0 ? decode709(toned) / y : blackGain;
      if (blacks > 0) lift = decode709(blacksCurve(toned, blacks)) - decode709(toned);
    }
    const toneRed = baseRed * gain + lift;
    const toneGreen = baseGreen * gain + lift;
    const toneBlue = baseBlue * gain + lift;
    const luminance = 0.2126 * toneRed + 0.7152 * toneGreen + 0.0722 * toneBlue;
    const cb = (toneBlue - luminance) / 1.8556;
    const cr = (toneRed - luminance) / 1.5748;
    const chroma = vibrance === 0 ? saturation : saturation * vibranceGain(toneRed, toneGreen, toneBlue, vibrance);
    const u = chroma * (cb * cos - cr * sin);
    const v = chroma * (cb * sin + cr * cos);
    const red = luminance + 1.5748 * v;
    const blue = luminance + 1.8556 * u;
    const green = (luminance - 0.2126 * red - 0.0722 * blue) / 0.7152;
    out[0] = encode709(clamp01(red));
    out[1] = encode709(clamp01(green));
    out[2] = encode709(clamp01(blue));
  };
}

/** Vibrance scales chroma most on muted pixels: 1 + v(1 − c) with c the pixel's linear (max − min) / max. */
function vibranceGain(red: number, green: number, blue: number, vibrance: number): number {
  const maximum = Math.max(red, green, blue);
  const colorfulness = maximum > 0 ? (maximum - Math.min(red, green, blue)) / maximum : 0;
  return 1 + vibrance * (1 - Math.min(1, colorfulness));
}
/** Whites moves pure white by this much (encoded) at ±1; monotonic up to 0.25. */
export const WHITES_RANGE = 0.25;
/** Contrast, Brightness then Whites on encoded luminance, applied as a linear RGB gain. */
function toneCurve(v: number, settings: ColorSettings): number {
  const { contrast, brightness, whites } = settings;
  v += (contrast - 1) * v * (1 - v) * (2 * v - 1);
  v += 2 * brightness * v * (1 - v);
  return v + whites * WHITES_RANGE * v ** 4;
}
/** Blacks moves black by this much (encoded) at ±1: lowered as a gain that crushes, raised as an added lift. */
export const BLACKS_RANGE = 0.25;
function blacksCurve(v: number, blacks: number): number {
  return v + blacks * BLACKS_RANGE * (1 - v) ** 4;
}

export function isNeutralColor(settings: ColorSettings): boolean {
  return isNeutralLocalTone(settings) && isNeutralScalarColor(settings) && isNeutralAdvancedColor(settings);
}

export function isNeutralAdvancedColor(settings: ColorSettings): boolean {
  return isNeutralHsl(settings.hsl) && Object.values(settings.curves).every(isIdentityCurve);
}

/** One grade, or grades applied one after another on each other's encoded output. */
export function generateCube(settings: ColorSettings | readonly ColorSettings[], size = 65): string {
  const stages = (Array.isArray(settings) ? settings : [settings]).map((stage) => colorSchema.parse(stage));
  if (!Number.isInteger(size) || size < 2 || size > 129)
    throw new Error('LUT size must be an integer between 2 and 129.');
  const lines = ['TITLE "PasCap BT709 linear SDR v1"', `LUT_3D_SIZE ${size}`, 'DOMAIN_MIN 0 0 0', 'DOMAIN_MAX 1 1 1'];
  const grades = stages.map(compilePixelGrade);
  const grade = (rgb: RGB): RGB => grades.reduce((value, stage) => stage(value), rgb);
  // .cube convention: red is the fastest-moving coordinate.
  for (let blue = 0; blue < size; blue++) {
    for (let green = 0; green < size; green++) {
      for (let red = 0; red < size; red++) {
        lines.push(
          grade([red / (size - 1), green / (size - 1), blue / (size - 1)])
            .map((v) => v.toFixed(9))
            .join(' '),
        );
      }
    }
  }
  return `${lines.join('\n')}\n`;
}
