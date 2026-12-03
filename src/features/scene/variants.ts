/** A space's lighter LCC exports and which one a device loads (2026-12-03). Pure: tests import it. */
import type { LighterVariants, Scene } from '../../@types/scene.types';
import type { Tier } from '../../@types/config.types';

/** Which upload a device at `tier` loads (2026-12-03): its tier's export when the space has one,
 *  else the next one up, else the full scan. Never a lighter one than its tier asks for. */
export function variantFor(s: Pick<Scene, 'variants'>, tier: Tier): Tier {
  if (tier === 'low' && s.variants?.low) return 'low';
  if (tier !== 'high' && s.variants?.medium) return 'medium';
  return 'high';
}

/** A published or draft doc's lighter LCC exports (server store.js lighterVariants). */
export function lighterVariants(doc: { splat?: { format?: string; variants?: Partial<Record<Tier, { assetId?: string; meta?: string }>> } }): LighterVariants {
  if ((doc.splat?.format ?? 'lcc2') !== 'lcc2') return {};
  const out: LighterVariants = {};
  for (const t of ['medium', 'low'] as const) {
    const v = doc.splat?.variants?.[t];
    if (v?.assetId && v.meta && !v.assetId.startsWith('local:')) out[t] = { assetId: v.assetId, meta: v.meta };
  }
  return out;
}
