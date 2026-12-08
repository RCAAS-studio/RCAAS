/**
 * Three quality tiers — high / medium / low (CLAUDE.md §8). Resolved once per
 * session, before the SDK loads, because the tier decides which splat variant
 * gets fetched.
 *
 * There is no reliable device-capability API on the web — every signal below
 * is missing or lies on some browser. This is a GUESS, corrected by
 * MEASUREMENT (§8.1). Extends src/lib/lccConfig.js's tier profile table;
 * this file owns detection, persistence and the measured-downgrade — lccConfig
 * owns what each tier means to the SDK loader.
 */
import type { Tier, TierResolution } from '../../@types/config.types';

export const TIER_ORDER: Tier[] = ['low', 'medium', 'high'];
const STORAGE_PREFIX = 'splatspace.tier.';
const FPS_FLOOR = 24; // median below this for 3s straight -> downgrade once
const FPS_WINDOW_MS = 5000;

/* ------------------------------------------------------------------ */
/* Rule 1: no WebGL2, no splat — constraint 5 (the CTA must still work) */
/* ------------------------------------------------------------------ */

let _webgl2: boolean | null = null;
export function hasWebGL2(): boolean {
  if (_webgl2 !== null) return _webgl2;
  if (typeof document === 'undefined') return false;
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    _webgl2 = !!gl;
  } catch {
    _webgl2 = false;
  }
  return _webgl2;
}

/* ------------------------------------------------------------------ */
/* A stable-ish per-device key, so the persisted tier survives reloads  */
/* without needing an account. Best-effort; a wrong key just means a    */
/* fresh guess, which is exactly the fallback behaviour anyway.         */
/* ------------------------------------------------------------------ */

function deviceKey(): string {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    const dbg = gl?.getExtension('WEBGL_debug_renderer_info');
    const renderer = dbg ? gl!.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : '';
    return [
      navigator.userAgent,
      renderer,
      navigator.hardwareConcurrency,
      navigator.deviceMemory,
      window.devicePixelRatio
    ].join('|');
  } catch {
    return 'unknown';
  }
}

function hashKey(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- parsed JSON of unknown prior shape
function readStorage(key: string): any {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null');
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private mode / storage full — degrade to guess-every-load, harmless */
  }
}

/** The visitor's own pick in the tour's Quality menu (2026-12-03, the owner asked for one):
 *  it wins over the guess and the measurement, and is never downgraded behind their back.
 *  Applies from the next page load (the SDK renderer is a page singleton, CLAUDE.md rule 6). */
export function setManualTier(tier: Tier) {
  if (TIER_ORDER.includes(tier)) writeStorage(STORAGE_PREFIX + 'manual', tier);
}
export const manualTier = (): Tier | null => {
  const t = readStorage(STORAGE_PREFIX + 'manual');
  return TIER_ORDER.includes(t) ? t : null;
};

export function clearManualTier() {
  try { localStorage.removeItem(STORAGE_PREFIX + 'manual'); } catch { /* ignore */ }
}

/* ------------------------------------------------------------------ */
/* Rules 2-5, 8: the guess                                              */
/* ------------------------------------------------------------------ */

/**
 * What kind of GPU the WebGL renderer string names (2026-12-08). Integrated
 * graphics and software rendering overheat or crawl on full-density splats,
 * so they start on low whatever the CPU and memory say: an 8-core laptop with
 * Intel UHD used to be guessed high. Unknown (masked, Apple, odd names) falls
 * back to the CPU/memory rules.
 */
export function gpuClass(renderer: string): 'software' | 'integrated' | 'discrete' | 'unknown' {
  const r = renderer.toLowerCase();
  if (!r) return 'unknown';
  if (/swiftshader|llvmpipe|softpipe|basic render|software/.test(r)) return 'software';
  if (/nvidia|geforce|quadro|rtx|gtx|radeon (rx|pro)|\brx \d{3,4}|arc\(tm\) a\d|arc a\d/.test(r)) return 'discrete';
  if (/intel|\buhd\b|iris|mali|adreno|powervr|radeon\(tm\) graphics|radeon graphics|vega \d+ graphics|apple gpu/.test(r)) return 'integrated';
  return 'unknown';
}

function gpuRenderer(): string {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    const dbg = gl?.getExtension('WEBGL_debug_renderer_info');
    return dbg ? String(gl!.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
  } catch {
    return '';
  }
}

export function guessTier(gpu = gpuClass(gpuRenderer())): Tier {
  try {
    if (navigator.connection?.saveData) return 'low'; // rule 8
  } catch { /* no Network Information API */ }
  if (gpu === 'software') return 'low';

  const coarse = (() => {
    try { return matchMedia('(pointer: coarse)').matches; } catch { return false; }
  })();
  const cores = navigator.hardwareConcurrency; // undefined on some browsers
  const mem = navigator.deviceMemory; // Chromium only; undefined elsewhere

  if (!coarse && gpu === 'integrated') return 'low'; // laptops on shared graphics: the overheating ones
  if (coarse && mem === undefined) return 'medium'; // rule 2: iOS gives us almost nothing
  if (coarse && (mem !== undefined && mem <= 4 || cores !== undefined && cores <= 6)) return 'low'; // rule 3
  if (!coarse && gpu !== 'integrated' && (mem ?? 0) >= 8 && (cores ?? 0) >= 8) return 'high'; // rule 4
  return 'medium'; // rule 5: default when unsure
}

/* ------------------------------------------------------------------ */
/* Resolve once per load: the visitor's pick, else device measurement,   */
/* else a safe guess.                                                    */
/* ------------------------------------------------------------------ */

export function resolveInitialTier(): TierResolution {
  if (!hasWebGL2()) return { tier: 'low', guessed: 'low', source: 'no-webgl2' };

  const key = STORAGE_PREFIX + hashKey(deviceKey());
  const persisted = readStorage(key);
  const guessed = guessTier();
  const manual = manualTier();
  if (manual) return { tier: manual, guessed, source: 'manual', deviceStorageKey: key };
  if (persisted?.tier && TIER_ORDER.includes(persisted.tier)) {
    return { tier: persisted.tier, guessed, source: 'measured', deviceStorageKey: key };
  }
  return { tier: guessed, guessed, source: 'guess', deviceStorageKey: key };
}

export function persistMeasuredTier(deviceStorageKey: string | undefined, tier: Tier) {
  if (!deviceStorageKey) return;
  writeStorage(deviceStorageKey, { tier, at: Date.now() });
}

/* ------------------------------------------------------------------ */
/* Rule 6: verify by measurement — a rolling median FPS, one downgrade  */
/* ------------------------------------------------------------------ */

/**
 * Call `.sample(dtSeconds)` once per rendered frame after the scene is ready.
 * Fires `onDowngrade(nextTier)` once if the median frame rate over a 5s
 * window stays below FPS_FLOOR for 3 such windows running — never
 * auto-upgrades (oscillating tiers reads as a bug to a visitor). The caller
 * arms it only when there is something lower to fall to (useSceneManager):
 * 'low' falls to 'low', which then gives up the phone pixel budget
 * (canvasDpr).
 */
export function createFpsMonitor({ tier, onDowngrade }: { tier: Tier; onDowngrade: (next: Tier, medianFps: number) => void }) {
  let samples: number[] = [];
  let windowStart = performance.now();
  let badWindows = 0;
  let done = false;

  return {
    sample(dt: number) {
      if (done) return;
      if (dt > 0) samples.push(1 / dt);
      const now = performance.now();
      if (now - windowStart < FPS_WINDOW_MS) return;

      const sorted = samples.slice().sort((a, b) => a - b);
      const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 60;
      samples = [];
      windowStart = now;

      if (median < FPS_FLOOR) {
        badWindows++;
        if (badWindows >= 3) {
          done = true;
          const i = TIER_ORDER.indexOf(tier);
          const next = TIER_ORDER[Math.max(0, i - 1)];
          onDowngrade(next, median);
        }
      } else {
        badWindows = 0;
      }
    }
  };
}

/**
 * The open space's quality watch: one FPS monitor at a time, for the space
 * that is open now, and one downgrade per visit (2026-12-01). `reset()` as a
 * space starts loading drops the last space's monitor, so frames while the
 * next one streams in, or a monitor that outlived its space, can never make a
 * quality decision; `arm()` once the space is ready.
 */
export function createQualityWatch(onDowngrade: (next: Tier, medianFps: number) => void) {
  let monitor: ReturnType<typeof createFpsMonitor> | null = null;
  let space = 0;
  let downgraded = false;
  return {
    reset() { monitor = null; space++; },
    /** `canDrop`: there is something lower to show (canvasDpr). */
    arm(tier: Tier, canDrop: boolean) {
      monitor = null;
      if (downgraded || !canDrop) return;
      const mine = space;
      monitor = createFpsMonitor({
        tier,
        onDowngrade: (next, median) => {
          if (mine !== space || downgraded) return; // another space is open now
          downgraded = true;
          monitor = null;
          onDowngrade(next, median);
        }
      });
    },
    sample(dt: number) { monitor?.sample(dt); },
    armed: () => !!monitor,
    downgraded: () => downgraded
  };
}


/**
 * Phones and tablets: megapixels of drawing buffer per tier. A fixed ratio
 * left a low-tier phone at 1× on a 2.5–3× screen (a third of its sharpness);
 * a budget gives a small phone more pixels and a big tablet no more than
 * before. Only ever raises the tier's ratio, never above the screen's own.
 */
const TOUCH_BUDGET_MP: Record<Tier, number> = { low: 0.5, medium: 0.8, high: 1.2 };

/**
 * The Canvas's device-pixel-ratio. Desktop (`touch` false): the tier's ratio
 * (`tierDpr`, lccConfig's table),
 * capped by the screen, exactly as before. Touch: the larger of that and the
 * tier's pixel budget over the CSS viewport. `dropped`: the FPS monitor
 * measured this device too slow at the lowest tier, so it gets plain 1×.
 */
export function canvasDpr({ tier, tierDpr, dropped = false, deviceDpr, cssWidth, cssHeight, touch }: {
  tier: Tier; tierDpr: number; dropped?: boolean; deviceDpr: number; cssWidth: number; cssHeight: number; touch: boolean;
}): number {
  let dpr = tierDpr;
  // A PC measured too slow at the lowest tier: draw fewer pixels than its screen (2026-12-08)
  if (!touch && dropped && tier === 'low') dpr = Math.min(dpr, 0.75);
  const area = cssWidth * cssHeight;
  if (touch && !(dropped && tier === 'low') && area > 0) {
    dpr = Math.max(dpr, Math.sqrt((TOUCH_BUDGET_MP[tier] * 1e6) / area));
  }
  return Math.min(dpr, deviceDpr || 1);
}

/* ------------------------------------------------------------------ */
/* One log line per load — every quality bug report starts here         */
/* ------------------------------------------------------------------ */

export function logTierLine(
  { tier, guessed, downgraded, variant, bytes }:
  { tier: Tier; guessed: Tier; downgraded?: boolean; variant?: string; bytes?: number }
) {
  const guessNote = downgraded
    ? ` (guessed: ${guessed}, downgraded: fps)`
    : tier !== guessed ? ` (guessed: ${guessed})` : '';
  const bytesNote = typeof bytes === 'number' ? ` bytes=${(bytes / 1e6).toFixed(1)}MB` : '';
  console.log(`[tier] tier=${tier}${guessNote} variant=${variant ?? tier}${bytesNote}`);
}
