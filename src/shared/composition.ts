import { createColorSettings, type ColorSettings, type RGB } from './color.js';
import { NEUTRAL_DETAIL } from './detail.js';
import { adjustmentAt, adjustmentColorAt, gradeChainPixel, sourceGrades } from './grade.js';
import type { ProjectDocument, VideoLayer } from './model.js';
import { evaluateSpatial } from './spatial.js';
import type { PreviewLayer } from './timeline.js';

/** What the Original preview bypasses: all Color and Detail, clip grades with Detail, or adjustments. */
export type OriginalMode = 'all' | 'clip' | 'adjustment';

/** A source as the Original preview in `mode` shows it; geometry, Opacity and fades remain. */
export function originalSample(sample: PreviewLayer, mode: OriginalMode): PreviewLayer {
  return {
    ...sample,
    ...(mode === 'adjustment' ? {} : { grade: createColorSettings(), detail: { ...NEUTRAL_DETAIL } }),
    ...(mode === 'clip' ? {} : { color: createColorSettings() }),
  };
}

/** The Color every video track gets at a project frame: its adjustment's, or neutral without one or while it is off. */
export function adjustmentColor(project: Pick<ProjectDocument, 'adjustments'>, projectFrame: number): ColorSettings {
  const item = adjustmentAt(project.adjustments, projectFrame);
  return item?.enabled ? adjustmentColorAt(item, projectFrame) : createColorSettings();
}

/** The track's Opacity at a project frame, from its Transform. */
export function opacityAt(layer: VideoLayer, projectFrame: number): number {
  return evaluateSpatial(layer.transform, projectFrame).opacity;
}

/** Encoded BT.709, each source graded by its clip then the adjustment, premultiplied within a dissolve, source-over across layers. */
export function compositePixel(layers: readonly PreviewLayer[], sampleSource: (layer: PreviewLayer) => RGB): RGB {
  const result: [number, number, number] = [0, 0, 0];
  const ids = [...new Set(layers.map((layer) => layer.layerId))];
  for (const id of ids) {
    const group = layers.filter((layer) => layer.layerId === id);
    const color: [number, number, number] = [0, 0, 0];
    let alpha = 0;
    for (const layer of group) {
      const graded = gradeChainPixel(sampleSource(layer), sourceGrades(layer.grade, layer.color).stages);
      const coverage = layer.opacity * layer.blendWeight;
      alpha += coverage;
      for (let channel = 0; channel < 3; channel++) color[channel]! += graded[channel]! * coverage * layer.brightness;
    }
    for (let channel = 0; channel < 3; channel++) result[channel] = color[channel]! + result[channel]! * (1 - alpha);
  }
  return result;
}
