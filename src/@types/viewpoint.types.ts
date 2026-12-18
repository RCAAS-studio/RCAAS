export interface PathWaypoint {
  pos: [number, number, number];
  look: [number, number, number];
}

/** How a track moves between its keyframes (2026-12-18): smooth eases in and out, linear keeps an even
 *  pace. Absent in older docs: smooth (what every track did before). */
export type TrackEase = 'smooth' | 'linear';

/** An authored camera shot (CLAUDE.md's "Track", legacy name in this file — §13). */
export interface Viewpoint {
  id: string;
  label: string;
  seconds: number;
  path: PathWaypoint[];
  thumb?: string;
  fov?: number;
  ease?: TrackEase;
  /** Narration played on arriving here (an asset path), and its words. */
  audio?: string;
  transcript?: string;
  /** Set only on entries saved this session, so the editor knows what's editable. */
  session?: boolean;
}
