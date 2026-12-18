import { z } from 'zod';
import { COLOR_CONTROLS, colorSchema, createColorSettings, NEUTRAL_COLOR, type ColorSettings } from './color.js';

export const COLOR_PRESET_IDS = ['natural', 'bright-alpine', 'soft'] as const;
export const colorPresetIdSchema = z.enum(COLOR_PRESET_IDS);
export type ColorPresetId = (typeof COLOR_PRESET_IDS)[number];

type PresetOverrides = Omit<Partial<ColorSettings>, 'hsl' | 'curves'> & {
  hsl?: Partial<ColorSettings['hsl']>;
  curves?: Partial<ColorSettings['curves']>;
};

function presetColor(overrides: PresetOverrides): Readonly<ColorSettings> {
  const neutral = createColorSettings();
  const color = colorSchema.parse({
    ...neutral,
    ...overrides,
    hsl: { ...neutral.hsl, ...overrides.hsl },
    curves: { ...neutral.curves, ...overrides.curves },
  });
  for (const band of Object.values(color.hsl)) Object.freeze(band);
  for (const curve of Object.values(color.curves)) {
    curve.forEach(Object.freeze);
    Object.freeze(curve);
  }
  Object.freeze(color.hsl);
  Object.freeze(color.curves);
  return Object.freeze(color);
}

export const COLOR_PRESETS = Object.freeze([
  Object.freeze({
    id: 'natural',
    name: 'Natural',
    description: 'A restrained, slightly warmer balance with gentle color.',
    color: presetColor({
      temperature: 0.06,
      contrast: 1.02,
      saturation: 1.03,
      vibrance: 0.06,
      shadows: 0.03,
    }),
  }),
  Object.freeze({
    id: 'bright-alpine',
    name: 'Bright alpine',
    description: 'Open shadows and soften highlights while keeping the color cool.',
    color: presetColor({
      temperature: -0.08,
      contrast: 1.01,
      saturation: 1.04,
      vibrance: 0.1,
      highlights: -0.08,
      shadows: 0.1,
      whites: -0.04,
      hdr: 0.04,
      hsl: { blue: { ...NEUTRAL_COLOR.hsl.blue, saturation: 0.05 } },
    }),
  }),
  Object.freeze({
    id: 'soft',
    name: 'Soft',
    description: 'Ease contrast and color with a gentle matte curve.',
    color: presetColor({
      contrast: 0.95,
      saturation: 0.96,
      vibrance: 0.04,
      highlights: -0.04,
      shadows: 0.04,
      blacks: 0.02,
      localContrast: -0.08,
      curves: {
        master: [
          { x: 0, y: 0.006 },
          { x: 0.5, y: 0.5 },
          { x: 1, y: 0.994 },
        ],
      },
    }),
  }),
] as const);

export function colorPreset(id: ColorPresetId): (typeof COLOR_PRESETS)[number] {
  const preset = COLOR_PRESETS.find((item) => item.id === id);
  if (!preset) throw new Error(`Unknown Color preset: ${id}.`);
  return preset;
}

/** Scale a complete grade from neutral to a preset/look, preserving valid HSL and curve structures. */
export function colorAtIntensity(target: ColorSettings, intensity: number): ColorSettings {
  if (!Number.isFinite(intensity) || intensity < 0 || intensity > 1)
    throw new Error('Color intensity must be between 0 and 1.');
  const validated = colorSchema.parse(target);
  if (intensity === 0) return createColorSettings();
  if (intensity === 1) return structuredClone(validated);

  const scalars = Object.fromEntries(
    COLOR_CONTROLS.map(({ key }) => [
      key,
      key === 'contrast' || key === 'saturation'
        ? positiveGeometric(NEUTRAL_COLOR[key], validated[key], intensity)
        : NEUTRAL_COLOR[key] + (validated[key] - NEUTRAL_COLOR[key]) * intensity,
    ]),
  );
  const hsl = Object.fromEntries(
    Object.keys(NEUTRAL_COLOR.hsl).map((band) => {
      const key = band as keyof ColorSettings['hsl'];
      return [
        key,
        {
          hue: validated.hsl[key].hue * intensity,
          saturation: validated.hsl[key].saturation * intensity,
          lightness: validated.hsl[key].lightness * intensity,
        },
      ];
    }),
  );
  const curves = Object.fromEntries(
    Object.keys(NEUTRAL_COLOR.curves).map((channel) => {
      const key = channel as keyof ColorSettings['curves'];
      return [key, validated.curves[key].map(({ x, y }) => ({ x, y: x + (y - x) * intensity }))];
    }),
  );
  return colorSchema.parse({ ...scalars, hsl, curves });
}

function positiveGeometric(neutral: number, target: number, intensity: number): number {
  if (target <= 0) return neutral * (1 - intensity);
  return neutral * (target / neutral) ** intensity;
}
