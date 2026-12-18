/**
 * What counts as the visitor's own camera input, shared by the walker
 * (useLccWalker), the flight director (useCameraDirector) and the tour's
 * dropdowns. No imports, so tests load it without the SDK.
 */

/**
 * True when a keystroke belongs to a text field rather than the camera.
 *
 * The listeners are on `window`, so without this every character typed
 * anywhere in the studio also drove the walker: WASD walked, N flipped
 * walk/fly, B/H/V dropped scene objects, and `Space` was preventDefault-ed —
 * which meant a space could not be typed into any input at all.
 *
 * Guard keydown with this, never keyup: a key held down over the canvas and
 * released after focus moved into a field must still be cleared, or it stays
 * in `keys` and the visitor walks forever.
 */
export function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA'
    || el.tagName === 'SELECT' || el.isContentEditable
    // a group of controls that owns its keys (the studio's track timeline, 2026-12-18): Space, Enter
    // and the arrows work its buttons there, and don't walk, jump or end its preview
    || !!el.closest?.('[data-own-keys]');
}

/**
 * True for an event that is the visitor taking the camera: a key that isn't
 * typed into a field, or a press, wheel or touch on the 3D view itself. A tap
 * on a button (Pause, sound, the enquiry) is not: aborting on Pause's own
 * pointerdown made its click restart the tour.
 */
export function isCameraInput(e: { type: string; target: EventTarget | null }): boolean {
  if (e.type === 'keydown') return !isTypingTarget(e.target);
  return (e.target as Element | null)?.tagName === 'CANVAS';
}

/**
 * A dropdown picked with the mouse or a finger lets go of the keyboard once
 * the pick is made, so W A S D walk again: the walker ignores keys while a
 * <select> has focus (arrows and letters belong to it). Picked with the
 * keyboard, it keeps focus, so arrows still step through its options.
 *
 *   <select {...pointerPick} onChange={(e) => { ...; letGoAfterPick(e.currentTarget); }}>
 */
const pickedByPointer = new WeakSet<object>();
export const pointerPick = {
  onPointerDown: (e: { currentTarget: object }) => { pickedByPointer.add(e.currentTarget); },
  onKeyDown: (e: { currentTarget: object }) => { pickedByPointer.delete(e.currentTarget); },
};
export function letGoAfterPick(el: { blur(): void }) {
  if (pickedByPointer.delete(el)) el.blur();
}
