import { useEffect, useId, useState, type FormEvent } from 'react';
import { colorAtIntensity, COLOR_PRESETS, type ColorPresetId } from '../shared/color-presets.js';
import { MAX_COLOR_LOOK_NAME_LENGTH, MAX_SAVED_COLOR_LOOKS, type SavedColorLook } from '../shared/color-looks.js';
import type { ColorSettings } from '../shared/color.js';
import type { EditCommand } from '../shared/commands.js';
import { callOperation } from './operations.js';
import { livePreview } from './live-preview.js';
import { Popover } from './Popover.js';
import { ValueControl } from './ValueControl.js';
import './color-presets.css';

type Selection = { type: 'preset'; id: ColorPresetId } | { type: 'look'; id: string };

interface Props {
  clipId?: string;
  adjustmentId?: string;
  color: ColorSettings;
  hasKeyframes: boolean;
  disabled: boolean;
  onEdit: (command: EditCommand) => void;
}

function operationError(error: unknown): string {
  return error instanceof Error ? error.message : 'The saved Color look operation failed.';
}

export function ColorPresets({ clipId, adjustmentId, color, hasKeyframes, disabled, onEdit }: Readonly<Props>) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<Selection | null>(null);
  const [intensity, setIntensity] = useState(100);
  const [draft, setDraft] = useState<number | null>(null);
  const [savedLooks, setSavedLooks] = useState<SavedColorLook[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const target = (): { clipIds: [string] } | { adjustmentId: string } => {
    if (clipId !== undefined) return { clipIds: [clipId] };
    if (adjustmentId !== undefined) return { adjustmentId };
    throw new Error('A Color look needs a clip or adjustment owner.');
  };
  const builtInPresets = adjustmentId === undefined ? [] : COLOR_PRESETS;
  const preset = selected?.type === 'preset' ? builtInPresets.find((item) => item.id === selected.id) : undefined;
  const savedLook = selected?.type === 'look' ? savedLooks.find((look) => look.id === selected.id) : undefined;
  const selectedColor = preset?.color ?? savedLook?.color;
  const previewIntensity = (draft ?? intensity) / 100;
  const atCapacity = savedLooks.length >= MAX_SAVED_COLOR_LOOKS;

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    setSavedLooks([]);
    setError(null);
    callOperation('list_color_looks', {}, { signal: controller.signal })
      .then(
        ({ looks }) => setSavedLooks(looks),
        (cause: unknown) => {
          if (!controller.signal.aborted) setError(operationError(cause));
        },
      )
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [open]);

  useEffect(() => {
    if (!open || !selectedColor) return;
    livePreview({
      type: 'color',
      ...target(),
      color: colorAtIntensity(selectedColor, previewIntensity),
    });
    return () => livePreview(null);
  }, [open, selectedColor, previewIntensity, clipId, adjustmentId]);

  const openChange = (next: boolean): void => {
    setOpen(next);
    setDraft(null);
    if (next) {
      setSelected(null);
      setIntensity(100);
      setError(null);
      setRenaming(null);
      setConfirmingDelete(null);
    }
  };

  const apply = (close: () => void): void => {
    if (disabled || !selectedColor) return;
    onEdit({ type: 'color', ...target(), color: colorAtIntensity(selectedColor, intensity / 100) });
    close();
  };

  const save = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (disabled || busy || atCapacity) return;
    setBusy(true);
    setError(null);
    try {
      const { look } = await callOperation('save_color_look', { name, color });
      setSavedLooks((current) => [...current, look]);
      setSelected({ type: 'look', id: look.id });
      setIntensity(100);
      setName('');
    } catch (cause) {
      setError(operationError(cause));
    } finally {
      setBusy(false);
    }
  };

  const rename = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (disabled || busy || !renaming) return;
    setBusy(true);
    setError(null);
    try {
      const { look } = await callOperation('rename_color_look', { id: renaming.id, name: renaming.name });
      setSavedLooks((current) => current.map((item) => (item.id === look.id ? look : item)));
      setRenaming(null);
    } catch (cause) {
      setError(operationError(cause));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (look: SavedColorLook): Promise<void> => {
    if (disabled || busy) return;
    setBusy(true);
    setError(null);
    try {
      await callOperation('delete_color_look', { id: look.id });
      setSavedLooks((current) => current.filter((item) => item.id !== look.id));
      if (selected?.type === 'look' && selected.id === look.id) setSelected(null);
      setConfirmingDelete(null);
    } catch (cause) {
      setError(operationError(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="color-presets">
      <Popover
        label="Color looks"
        title="Preview and apply a built-in preset or saved look"
        className="color-presets-popover"
        disabled={disabled}
        trigger="Looks"
        onOpenChange={openChange}
      >
        {(close) => (
          <div className="color-presets-panel">
            {builtInPresets.length > 0 && (
              <fieldset className="color-presets-options">
                <legend>Built-in presets</legend>
                {builtInPresets.map((item) => (
                  <label key={item.id}>
                    <input
                      type="radio"
                      name={`${id}-look`}
                      aria-label={item.name}
                      checked={selected?.type === 'preset' && selected.id === item.id}
                      onChange={() => {
                        setSelected({ type: 'preset', id: item.id });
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
            )}
            <fieldset className="color-presets-options color-presets-saved">
              <legend>Saved looks</legend>
              {loading && <p className="color-presets-message">Loading saved looks…</p>}
              {!loading && savedLooks.length === 0 && <p className="color-presets-message">No saved looks yet.</p>}
              {savedLooks.map((look) => (
                <div className="color-presets-saved-row" key={look.id}>
                  {renaming?.id === look.id ? (
                    <form className="color-presets-rename" onSubmit={(event) => void rename(event)}>
                      <label htmlFor={`${id}-rename-${look.id}`}>Look name</label>
                      <input
                        id={`${id}-rename-${look.id}`}
                        value={renaming.name}
                        maxLength={MAX_COLOR_LOOK_NAME_LENGTH}
                        required
                        onChange={(event) => setRenaming({ ...renaming, name: event.currentTarget.value })}
                      />
                      <button type="submit" className="secondary-button small" disabled={busy || disabled}>
                        Save name
                      </button>
                      <button
                        type="button"
                        className="secondary-button small"
                        disabled={busy}
                        onClick={() => setRenaming(null)}
                      >
                        Cancel
                      </button>
                    </form>
                  ) : (
                    <>
                      <label>
                        <input
                          type="radio"
                          name={`${id}-look`}
                          aria-label={look.name}
                          checked={selected?.type === 'look' && selected.id === look.id}
                          onChange={() => {
                            setSelected({ type: 'look', id: look.id });
                            setDraft(null);
                          }}
                        />
                        <span>{look.name}</span>
                      </label>
                      <div className="color-presets-look-actions">
                        {confirmingDelete === look.id ? (
                          <>
                            <span>Delete this look?</span>
                            <button
                              type="button"
                              className="secondary-button small"
                              disabled={busy || disabled}
                              onClick={() => void remove(look)}
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              className="secondary-button small"
                              disabled={busy}
                              onClick={() => setConfirmingDelete(null)}
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="text-button"
                              disabled={busy || disabled}
                              onClick={() => {
                                setRenaming({ id: look.id, name: look.name });
                                setConfirmingDelete(null);
                              }}
                            >
                              Rename
                            </button>
                            <button
                              type="button"
                              className="text-button"
                              disabled={busy || disabled}
                              onClick={() => {
                                setConfirmingDelete(look.id);
                                setRenaming(null);
                              }}
                            >
                              Delete
                            </button>
                          </>
                        )}
                      </div>
                    </>
                  )}
                </div>
              ))}
            </fieldset>
            <div className="color-control color-presets-intensity">
              <label htmlFor={`${id}-intensity`}>Intensity</label>
              <ValueControl
                id={`${id}-intensity`}
                aria-label="Look intensity"
                min={0}
                max={100}
                step={1}
                unit="%"
                value={intensity}
                disabled={!selectedColor || disabled}
                onCommit={setIntensity}
                onDraft={setDraft}
              />
              <span className="sr-only">0% is neutral; 100% applies the complete preset or saved look.</span>
            </div>
            {hasKeyframes && (
              <p className="color-presets-keyframes">
                Existing keyframes stay unchanged; animated settings continue to use their keyframes.
              </p>
            )}
            {error && (
              <p className="color-presets-error" role="alert">
                {error}
              </p>
            )}
            <form className="color-presets-save" onSubmit={(event) => void save(event)}>
              <label htmlFor={`${id}-save-name`}>Save current Color as a look</label>
              <div>
                <input
                  id={`${id}-save-name`}
                  value={name}
                  maxLength={MAX_COLOR_LOOK_NAME_LENGTH}
                  required
                  disabled={busy || atCapacity || disabled}
                  placeholder="Look name"
                  onChange={(event) => setName(event.currentTarget.value)}
                />
                <button
                  type="submit"
                  className="secondary-button small"
                  disabled={busy || atCapacity || disabled || name.trim().length === 0}
                >
                  Save
                </button>
              </div>
              {atCapacity && <small>The limit of 256 saved looks has been reached.</small>}
            </form>
            <div className="color-presets-actions">
              <button
                type="button"
                className="primary-button small"
                disabled={!selectedColor || disabled}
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
