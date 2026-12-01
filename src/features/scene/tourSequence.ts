import type { Viewpoint } from '../../@types/viewpoint.types';

export interface TourHandlers {
  onIndex?: (i: number) => void;
  /** Once, when the tour stops for any reason other than a new tour replacing it. */
  onEnd?: () => void;
}

/**
 * The guided tour: each view in turn, a short pause between them, round and
 * round until the visitor takes the camera.
 *
 * `cancel()` ends it for good, during a flight or in the pause between two
 * (2026-12-01: input in the pause was ignored, because no flight was running
 * for the director to abort, and the next view set off anyway). Nothing
 * resumes on its own afterwards. `flying` stays on through the pauses, so the
 * walker doesn't take over the camera between views; `cancel()` turns it off.
 */
export function createTour({ play, stop, setFlying, pauseMs = 700 }: {
  /** Fly one view; `onDone(false)` when the flight was cut short. */
  play: (vp: Viewpoint, onDone: (arrived: boolean) => void) => void;
  /** Cut the running flight short, if any. */
  stop: () => void;
  setFlying: (on: boolean) => void;
  pauseMs?: number;
}) {
  type Run = { list: Viewpoint[]; i: number; timer?: ReturnType<typeof setTimeout>; on: TourHandlers };
  let run: Run | null = null;

  const end = (r: Run) => {
    if (run !== r) return;
    run = null;
    clearTimeout(r.timer);
    setFlying(false);
    r.on.onEnd?.();
  };

  const step = (r: Run) => {
    if (run !== r) return;
    r.timer = undefined;
    r.on.onIndex?.(r.i);
    setFlying(true);
    play(r.list[r.i], (arrived) => {
      if (run !== r) return;
      if (!arrived) { end(r); return; }
      r.i = (r.i + 1) % r.list.length;
      r.timer = setTimeout(() => step(r), pauseMs);
    });
  };

  return {
    start(list: Viewpoint[], on: TourHandlers = {}) {
      if (!list?.length) return;
      const old = run;
      if (old) { run = null; clearTimeout(old.timer); } // replaced: no onEnd
      const r: Run = { list, i: 0, on };
      run = r;
      step(r);
    },
    /** Stop the tour now, flight or pause. A no-op when none is running. */
    cancel() {
      const r = run;
      if (!r) return;
      end(r);
      stop(); // its onDone sees run !== r and does nothing
    },
    running: () => run !== null,
  };
}
