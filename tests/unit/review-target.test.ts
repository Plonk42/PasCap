import { describe, expect, it, vi } from 'vitest';
import type { SourcePlayback } from '../../src/web/SourceReview.js';
import { reviewControls } from '../../src/web/use-review-target.js';

function setup(shownMedia: () => string | null) {
  const show = vi.fn((mediaId: string) => mediaId === shownMedia());
  const playback = { current: { toggle: vi.fn(), show } satisfies SourcePlayback };
  const setReview = vi.fn();
  const setChosen = vi.fn();
  return { show, setReview, setChosen, controls: reviewControls(playback, setReview, setChosen) };
}

describe('review target controls', () => {
  it('moves within the rendered recording without a render, and opens another one through React', () => {
    let rendered: string | null = null;
    const { show, setReview, controls } = setup(() => rendered);
    controls.source({ mediaId: 'a', frame: 3 }, false);
    expect(setReview).toHaveBeenLastCalledWith({ mediaId: 'a', frame: 3 });
    rendered = 'a';
    controls.source({ mediaId: 'a', frame: 9 }, false);
    expect(show).toHaveBeenLastCalledWith('a', 9);
    expect(setReview).toHaveBeenCalledTimes(1);
    expect(controls.current()).toEqual({ mediaId: 'a', frame: 9 });
  });

  it('never seeks the rendered recording while React has another one pending', () => {
    const { show, setReview, controls } = setup(() => 'a');
    controls.source({ mediaId: 'a', frame: 1 }, false);
    controls.source({ mediaId: 'b', frame: 2 }, false);
    show.mockClear();
    controls.source({ mediaId: 'a', frame: 4 }, false);
    expect(show).not.toHaveBeenCalled();
    expect(setReview).toHaveBeenLastCalledWith({ mediaId: 'a', frame: 4 });
  });

  it('returns to the chosen recording at its last displayed frame once hovering ends', () => {
    const { show, setReview, controls } = setup(() => 'a');
    controls.source({ mediaId: 'a', frame: 5 }, true);
    controls.displayed({ mediaId: 'a', frame: 7 });
    controls.source({ mediaId: 'a', frame: 40 }, false);
    controls.displayed({ mediaId: 'a', frame: 40 });
    controls.endHover();
    expect(show).toHaveBeenLastCalledWith('a', 7);
    controls.source({ mediaId: 'b', frame: 2 }, false);
    controls.endHover();
    expect(setReview).toHaveBeenLastCalledWith({ mediaId: 'a', frame: 7 });
  });

  it('reports the chosen recording only when a click, focus or close changes it, never on hover', () => {
    const { setChosen, controls } = setup(() => 'a');
    controls.source({ mediaId: 'a', frame: 1 }, false);
    expect(setChosen).not.toHaveBeenCalled();
    controls.source({ mediaId: 'a', frame: 2 }, true);
    controls.source({ mediaId: 'a', frame: 3 }, true);
    controls.source({ mediaId: 'b', frame: 3 }, false);
    controls.endHover();
    expect(setChosen.mock.calls).toEqual([['a']]);
    controls.source({ mediaId: 'b', frame: 4 }, false);
    controls.chooseShown();
    controls.close();
    expect(setChosen.mock.calls).toEqual([['a'], ['b'], [null]]);
  });

  it('closes a removed recording and forgets a removed choice', () => {
    const { setReview, controls } = setup(() => 'a');
    controls.source({ mediaId: 'a', frame: 5 }, true);
    expect(controls.remove(['b'])).toBe(false);
    expect(controls.remove(['a'])).toBe(true);
    expect(setReview).toHaveBeenLastCalledWith(null);
    controls.source({ mediaId: 'b', frame: 1 }, false);
    expect(controls.current()).toEqual({ mediaId: 'b', frame: 1 });
    controls.endHover();
    expect(controls.current()).toBeNull();
    expect(setReview).toHaveBeenLastCalledWith(null);
  });
});
