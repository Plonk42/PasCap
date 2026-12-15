# Temperature and Tint

Approved contract for [#68](https://github.com/Plonk42/PasCap/issues/68), with
[automatic white balance](#automatic-white-balance) from [#218](https://github.com/Plonk42/PasCap/issues/218)
and [Shadow tint](#shadow-tint) from [#342](https://github.com/Plonk42/PasCap/issues/342).
These are normalized **SDR color controls**, not Kelvin, HDR output or highlight
recovery. [Auto adjust](AUTO_ADJUST.md) sets those of a clip grade, as values or keyframes, with the same estimate. This
guide specifies behavior and required validation, not completed tests or hardware
qualification.

## Ownership, data and controls

Every clip grade and adjustment requires finite `color.temperature` in **−2…2** and
`color.tint` in **−1…1**; new ones start at **0**, neutral. Positive Temperature warms (red relative to
blue), negative cools; positive Tint adds magenta (red/blue relative to green),
negative adds green. Nonzero settings intentionally color grays.

Color belongs to [clip grades and adjustments](ROW_APPEARANCE.md): a clip's grade follows
its footage, and the adjustment covering a project frame grades every video track there, after
each clip's grade, including both dissolve sources. Video tracks have no Color.

Grade keyframes require exactly **fifteen nullable channels**, in control order:
`temperature`, `tint`, `shadowTint`, `exposure`, `brightness`, `contrast`,
`hue`, `saturation`, `vibrance`, `highlights`, `shadows`, `whites`, `blacks`, `hdr`, `localContrast`. Temperature and Tint are keyed
independently (a clip grade at source frames of its recording, an adjustment at frames counted
from its start), interpolate parameter values using their own
Easing at the left keyframe and hold endpoints. Keyframes without that enabled setting are
skipped. No keyframes for a setting means the grade's saved base; removing its final keyframe reveals
that unchanged base. HSL bands and master/RGB curves remain **static**, not new
animation channels. Speed is clip-only, never a grade setting.

The **Color** tab shows Temperature and Tint first in its Color group (the grade still
applies them before Exposure), then Auto white balance and Shadow tint. Main and stored
keyed settings use native sliders (step 0.01) with colored tracks (Temperature
blue → yellow, Tint green → magenta), adjacent exact numeric fields,
and reset to 0 by double-clicking the name. Main capture diamonds are always visible, with adjacent per-setting **Previous/Next** buttons because not every setting is enabled at every keyframe. Its single keyframe-line Previous/Next pair (with the keyframe count) visits every keyframe of the grade it edits.
Enabled setting chips in stored Color keyframe rows retain
their per-channel arrows. All main and stored per-channel arrows visit strictly
earlier/later keyframes where that channel is nonnull (zero is enabled).
There is no Animate toggle or stored preference.
Main capture uses the real playhead (for a clip grade, the source frame shown there), never
an inspected stored time. Visible easing selectors read **Easing**, with contextual
accessible names and interpolation unchanged. No schema or data changes result.
Sliders never create keyframes; animated main values without an enabled setting at the real
playhead are read-only until diamond capture.
Pointer movement previews the draft in the image without a document change; valid release is one Undo step. Escape/cancellation/capture loss/blur restores control and preview.
Numeric Enter/blur preserves entered precision; invalid drafts stay editable,
never clamp or default. Resets affect only the targeted base or existing keyframe;
Color Reset on an animated grade preserves its bases and static HSL/curves.

## One grading formula

Let $T$ be Temperature and $I$ Tint. Define positive linear-RGB raw gains:

$$
q = \left(2^{T/2+I/4},\;2^{-I/4},\;2^{-T/2+I/4}\right),\qquad
N=0.2126q_R+0.7152q_G+0.0722q_B,\qquad g=q/N.
$$

After inverse BT.709 decoding, apply $L'=L\odot g$ component-wise, **before**
Exposure's $2^{\mathrm{exposure}}$ multiplier. Do not clip the gains or intermediate
linear RGB. The complete order is inverse BT.709 → Temperature/Tint gains →
Exposure → [Shadow tint](#shadow-tint) → Contrast → Brightness → Whites/Blacks →
Hue/Saturation/Vibrance → final linear clipping and BT.709 encoding → static encoded HSL →
master curve → RGB curves → black-fade brightness → Opacity/spatial coverage and grouped
source-over.
See [the grading equations](../COLOR_AND_TIMING.md) for the remaining stages. Shadows,
Highlights, HDR and Local contrast are local stages on source pixels before this grade; see
[detail filters](DETAIL_FILTERS.md#local-shadows-and-highlights).

At $T=I=0$, all gains equal 1. Normalization preserves **neutral-white linear
BT.709 luminance before clipping only**: $0.2126g_R+0.7152g_G+0.0722g_B=1$.
It is not luminance preservation for arbitrary colored pixels or the final
clipped/encoded image, and does not keep grays neutral. HSL's gray protection
applies to its incoming RGB, which Temperature/Tint or Shadow tint may already have colored.

CPU reference, compiled CPU grade, native LUT generation/exact grading,
diagnostic reference and GPU shaders must use **this same math and stage order**,
not separate gain approximations. Existing native LUT interpolation, RGBA16 and
H.264/YUV quantization remain measured approximations, not different transforms.
Neutral HSL/identity curves retain scalar LUT paths; nonneutral advanced settings
require exact complete grading through composited export. The Original preview bypasses
Temperature/Tint and every other color stage, never Opacity, geometry or fades.
These appearance-only controls add no decoder, full-frame buffer, LUT array or
native process; existing frame/pixel/resource and A/V gates remain unchanged.

## Shadow tint

**Shadow tint** (`color.shadowTint`, keyframe channel `shadowTint`) is a Tint of the dark tones
only, in **−1…1**, neutral **0**, step 0.01, with Tint's sign: positive adds magenta, negative
adds green. Shadows lit by a blue sky on reddish rock and earth turn violet, and a global Tint
removing that turns the sky cyan. It is an ordinary animatable scalar setting of clip grades
and adjustments (diamond, Previous/Next, keyframes with their Easing, Reset, hold-to-compare),
shown after Tint's Auto white balance button with Tint's green → magenta slider track.

After the Temperature/Tint gains and Exposure, let $Y$ be the pixel's linear BT.709 luminance,
clamped to 0–1, $v=\mathrm{OETF}(Y)$ its encoded value and
$w=1-\mathrm{smoothstep}(0.2,0.6,v)$ (`SHADOW_TINT_RANGE`, `shadowTintWeight`): 1 in the
shadows, up to encoded luma 0.2, which includes the shade of a sunny scene, then fading smoothly
to 0 at 0.6 and above. With Shadow tint $S$ and $m=2^{Sw/4}$,

$$
L'=L\odot\frac{(m,\;1/m,\;m)}{0.2126\,m+0.7152/m+0.0722\,m}.
$$

In full shadow this equals a Tint of $S$; bright tones never change. The normalization preserves
a gray pixel's linear luminance, and the tone stages that follow use $Y$ from before Shadow tint.
The remaining scalar stages, HSL and curves follow unchanged. Shadow tint is part of the
per-pixel grade, not a local tone setting: CPU reference, compiled CPU grade, native LUT
generation/exact grading and GPU shaders use this same math in this order, and a static unkeyed
Shadow tint keeps the scalar LUT export path, like Temperature/Tint. Projects saved before it
open with `shadowTint` 0 in every grade's Color and `null` in every grade keyframe's values and
easing, so they look the same.

[Auto adjust](AUTO_ADJUST.md#analysis) sets Shadow tint last, to the green value that removes a
magenta cast left in its output's shadows (soft-limited, so a strong cast is mostly removed); it
never sets a magenta one. Auto white balance leaves it unchanged.

## Automatic white balance

**Auto white balance**, a button under Tint in the Color tab of a **clip grade** (adjustments have none, [#285](https://github.com/Plonk42/PasCap/issues/285)), estimates the light at the playhead and keyframes the grade's Temperature and Tint at the source frame shown there. It only chooses values: no
schema, grade stage, render, export or decoder changes. Its constants live in one
module, [white-balance.ts](../../src/shared/white-balance.ts), as starting values to tune on real flights.

**Frames.** The graded clip, with the real playhead on it (in a dissolve too), supplies
**16 project frames**: the playhead and up to **30 frames (1 s) on each side**, never
across that clip's ends, the other fifteen shared between the two sides in proportion to
their room and evenly spaced (the same window as [Auto adjust](AUTO_ADJUST.md)'s Playhead source, so both estimate
the same Temperature and Tint there). Each maps to the source frame the clip shows there
through `PlacedClip.retiming` (speed and Reverse). A temporary one-decoder reader
decodes them from the verified proxy, never an original, separate from the timeline and
source review lanes; each frame is drawn into a canvas of at most 320 × 180 pixels
(the decoded frame as the compositor uploads it), read back and closed at once. The
reader is released when done, failed or canceled.

**Per frame.** Letterbox rows/columns (no code above 16) are dropped. Pixels with a
channel at 250 or more, and their 3 × 3 neighbors, are clipped; linear luma below
0.002 is noise; both are ignored. Two estimates of the light $e$ in linear BT.709:

- Shades of Gray: $e_c=\big(\tfrac1n\sum c^2\big)^{1/2}$;
- 1st-order Gray-Edge: a 3 × 3 binomial blur, central-difference gradient magnitudes
  per channel, $e_c=\big(\tfrac1n\sum|\nabla c|^2\big)^{1/2}$, away from ignored pixels.
  Large uniform sky, sea or grass have almost no gradient, so they barely count.

The norm is 2: with a higher one the brightest pixels decide, and in landscapes those are the
blue sky and distant haze, read as a cool light that warms the whole picture.

The frame's light is their per-channel geometric mean, with confidence
$k=1-\min(1,\angle(e_{SoG},e_{GE})/8°)$. Fewer than 256 usable pixels or edge samples,
as on black, clipped or uniform frames, give no estimate. Gains proportional to $1/e$
are exactly Temperature/Tint gains (up to the luminance normalization):

$$T=\log_2(e_B/e_R),\qquad I=\log_2\!\big(e_G^2/(e_Re_B)\big).$$

**Pooling and damping.** The median of each frame's $T$, $I$ and $k$, so one frame facing
the sun or a passing subject does not decide; confidence halves when the robust spread
($1.4826\times$ median absolute deviation) of $T$ exceeds 0.25, a light change within
the window. With $\mathrm{soft}(x,m)=m\tanh(x/m)$, the captured values are
$T'=\mathrm{soft}(k\beta T,0.5)$, with $\beta=0.85$ for a cool cast ($T>0$) and $0.6$ for a
warm one, which viewers accept more readily (a sunset stays warm), and
$I'=\mathrm{soft}(0.3kI,0.3)$, rounded to thousandths. Tint is trusted far less than
Temperature: daylight barely leaves the blue–amber axis, so a green or magenta estimate is
mostly the scene's own color (foliage, earth, shade lit by the sky), and removing it turns a
blue sky cyan or a landscape magenta. No frame with an estimate is an
explicit error.

**Capture.** The result is captured at the source frame the clip shows at the real playhead, exactly like the two capture diamonds: it creates the grade keyframe there or joins the existing one, adopting the
Easing that keyframe's settings agree on (else Linear), and overwrites only these two
values when they are already enabled. Both are one transaction, one Undo step. Running
it at two frames makes Temperature and Tint follow the light between them by ordinary
keyframe interpolation; there is no automatic per-frame adaptation. The keyframes stay with the clip's footage through trims and moves. It is unavailable, with the reason, when the playhead is off the clip, its recording has no verified proxy, or the grade holds 64 keyframes and none is at that source frame. Moving the playhead, selecting another clip, changing project, Escape or **Cancel** stop it without an edit. Analysis of the ungraded proxy makes the result absolute, not a change to the
current grade. [Auto adjust](AUTO_ADJUST.md) reuses this estimate over 1 s around the playhead, a whole clip or each clip of its track for the grades' Temperature and Tint values, or over 1 s around the playhead for a keyframe of twelve settings.

## Strict preservation and validation

Projects and version-1 export receipt snapshots must use the **current schema**. Missing
Temperature/Tint bases or either nullable keyframe field, unknown fields and saved clip
Color/correction are invalid. Reject documents and receipt snapshots saved before the current
schema, with track Color or British spelling, clearly with that reason; preserve their bytes and successful outputs, without
compatibility readers, injected defaults, fallback or automatic deletion.
Receipt/report/proxy/PCM format versions remain independent and unchanged (the
registries are version 3 (videos) and 2 (music), with full-content checksums);
new reference/measurement metadata identifies the current schema, historical evidence does
not change.

Required disposable checks cover strict bounds/rejection/preservation, neutral
identity, both axis signs and combined gains, pre-clipping neutral-white
luminance, intentionally colored grays, stage order and unchanged CPU/reference/
native/GPU error gates. Editing checks cover clip grades and adjustments, independent capture,
read-only gaps, final-keyframe removal, resets, invalid/canceled drafts, Undo/Redo and
live desktop/compact screenshots. Automatic white balance checks cover the estimator on
synthetic images (neutral, casts, outlier frame, sky, sunset, letterbox and clipping), the
window, capture, Undo, cancellation and failure, and that the analyzed pixels equal the
compositor input. No real-media jobs or new performance claims.
