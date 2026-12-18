import { describe, expect, it } from 'vitest';
import { createClip, createProject, projectSchema } from '../../src/shared/model.js';
import { applyCommand } from '../../src/shared/commands.js';
import { NEUTRAL_COLOR } from '../../src/shared/color.js';
import { COLOR_PRESETS, colorAtIntensity, colorPreset } from '../../src/shared/color-presets.js';
import { createAdjustment, GRADE_SETTINGS, gradeKeyframeSchema } from '../../src/shared/grade.js';

describe('Color presets', () => {
  it('scales complete grades from neutral and reaches each preset exactly', () => {
    for (const preset of COLOR_PRESETS) {
      expect(colorAtIntensity(preset.color, 0)).toEqual(NEUTRAL_COLOR);
      expect(colorAtIntensity(preset.color, 1)).toEqual(preset.color);
    }

    const natural = colorPreset('natural');
    const half = colorAtIntensity(natural.color, 0.5);
    expect(half.contrast).toBeCloseTo(Math.sqrt(natural.color.contrast), 12);
    expect(half.saturation).toBeCloseTo(Math.sqrt(natural.color.saturation), 12);
    expect(half.temperature).toBeCloseTo(natural.color.temperature / 2, 12);

    const alpine = colorAtIntensity(colorPreset('bright-alpine').color, 0.5);
    expect(alpine.hsl.blue.saturation).toBeCloseTo(0.025, 12);

    const soft = colorAtIntensity(colorPreset('soft').color, 0.5);
    expect(soft.curves.master[0]).toEqual({ x: 0, y: 0.003 });
  });

  it('rejects invalid intensity and does not expose mutable preset data', () => {
    expect(() => colorAtIntensity(colorPreset('natural').color, -0.01)).toThrow(/intensity/i);
    expect(() => colorAtIntensity(colorPreset('natural').color, 1.01)).toThrow(/intensity/i);
    expect(Object.isFrozen(COLOR_PRESETS)).toBe(true);
    expect(Object.isFrozen(colorPreset('natural'))).toBe(true);
    expect(Object.isFrozen(colorPreset('natural').color.hsl.blue)).toBe(true);
    expect(Object.isFrozen(colorPreset('natural').color.curves.master[0])).toBe(true);
  });

  it('applies presets as one adjustment Color edit, preserving keys and rejecting clips', () => {
    const document = createProject('preset-test', 'Preset test');
    const adjustment = createAdjustment('adjustment', 0, 60);
    adjustment.keyframes = [
      gradeKeyframeSchema.parse({
        frame: 10,
        values: { ...Object.fromEntries(GRADE_SETTINGS.map((setting) => [setting, null])), exposure: 0.4 },
        easing: { ...Object.fromEntries(GRADE_SETTINGS.map((setting) => [setting, null])), exposure: 'linear' },
      }),
    ];
    document.adjustments = [adjustment];
    const beforeKeyframes = structuredClone(document.adjustments[0]!.keyframes);
    const applied = applyCommand(projectSchema.parse(document), {
      type: 'color-patch',
      adjustmentId: 'adjustment',
      preset: 'bright-alpine',
      intensity: 50,
    });
    expect(applied.adjustments[0]!.color).toEqual(colorAtIntensity(colorPreset('bright-alpine').color, 0.5));
    expect(applied.adjustments[0]!.keyframes).toEqual(beforeKeyframes);
    expect(
      applyCommand(document, { type: 'color-patch', adjustmentId: 'adjustment', preset: 'natural' }).adjustments[0]!
        .color,
    ).toEqual(colorPreset('natural').color);
    expect(
      applyCommand(document, {
        type: 'color-patch',
        adjustmentId: 'adjustment',
        preset: 'natural',
        intensity: 0,
      }).adjustments[0]!.color,
    ).toEqual(NEUTRAL_COLOR);
    expect(() =>
      applyCommand(document, {
        type: 'color-patch',
        adjustmentId: 'adjustment',
        preset: 'natural',
        settings: { exposure: 0.2 },
      }),
    ).toThrow(/cannot be combined/i);
    expect(() =>
      applyCommand(document, {
        type: 'color-patch',
        adjustmentId: 'adjustment',
        intensity: 50,
      }),
    ).toThrow(/requires a built-in preset/i);

    const withClip = projectSchema.parse({
      ...createProject('clip-preset-test', 'Clip preset test'),
      clips: [createClip('clip', 'recording', 0, 20)],
    });
    expect(() => applyCommand(withClip, { type: 'color-patch', clipIds: ['clip'], preset: 'natural' })).toThrow(
      /adjustments only/i,
    );
    expect(() => applyCommand(withClip, { type: 'color-patch', clipIds: ['clip'], intensity: 50 })).toThrow(
      /requires a built-in preset/i,
    );
  });
});
