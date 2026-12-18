import { useEffect, useId, useState } from 'react';
import { colorAtIntensity, COLOR_PRESETS, type ColorPresetId } from '../shared/color-presets.js';
import type { EditCommand } from '../shared/commands.js';
import { livePreview } from './live-preview.js';
import { Popover } from './Popover.js';
import { ValueControl } from './ValueControl.js';
import './color-presets.css';

interface Props {
  adjustmentId: string;
  hasKeyframes: boolean;
  disabled: boolean;
  onEdit: (command: EditCommand) => void;
}

export function ColorPresets({ adjustmentId, hasKeyframes, disabled, onEdit }: Readonly<Props>) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<ColorPresetId | null>(null);
  const [intensity, setIntensity] = useState(100);
  const [draft, setDraft] = useState<number | null>(null);
  const preset = COLOR_PRESETS.find((item) => item.id === selected);
  const previewIntensity = (draft ?? intensity) / 100;

  useEffect(() => {
    if (!open || !preset) return;
    livePreview({
      type: 'color',
      adjustmentId,
      color: colorAtIntensity(preset.color, previewIntensity),
    });
    return () => livePreview(null);
  }, [open, adjustmentId, preset, previewIntensity]);

  const openChange = (next: boolean): void => {
    setOpen(next);
    setDraft(null);
    if (next) {
      setSelected(null);
      setIntensity(100);
    }
  };

  const apply = (close: () => void): void => {
    if (disabled || !preset) return;
    onEdit({
      type: 'color',
      adjustmentId,
      color: colorAtIntensity(preset.color, intensity / 100),
    });
    close();
  };

  return (
    <span className="color-presets">
      <Popover
        label="Color presets"
        title="Preview a built-in Color preset on this adjustment"
        className="color-presets-popover"
        disabled={disabled}
        trigger="Presets"
        onOpenChange={openChange}
      >
        {(close) => (
          <div className="color-presets-panel">
            <fieldset className="color-presets-options">
              <legend>Preset</legend>
              {COLOR_PRESETS.map((item) => (
                <label key={item.id}>
                  <input
                    type="radio"
                    name={`${id}-preset`}
                    aria-label={item.name}
                    checked={selected === item.id}
                    onChange={() => {
                      setSelected(item.id);
                      setDraft(null);
                    }}
                  />
                  <span>
                    {item.name}
                    <small>{item.description}</small>
                  </span>
                </label>
              ))}
            </fieldset>
            <div className="color-control color-presets-intensity">
              <label htmlFor={id}>Intensity</label>
              <ValueControl
                id={id}
                aria-label="Preset intensity"
                min={0}
                max={100}
                step={1}
                unit="%"
                value={intensity}
                disabled={!preset}
                onCommit={setIntensity}
                onDraft={setDraft}
              />
              <span className="sr-only">0% is neutral; 100% applies the full preset.</span>
            </div>
            {hasKeyframes && (
              <p className="color-presets-keyframes">
                Existing keyframes stay unchanged and continue to override animated settings.
              </p>
            )}
            <div className="color-presets-actions">
              <button
                type="button"
                className="primary-button small"
                disabled={!preset || disabled}
                onClick={() => apply(close)}
              >
                Apply
              </button>
              <button type="button" className="secondary-button small" onClick={close}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </Popover>
    </span>
  );
}
