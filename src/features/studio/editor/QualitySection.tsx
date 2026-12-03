'use client';

import { useState, useSyncExternalStore } from 'react';
import { setLighterVariant, splatFor, subscribeDoc } from '../../scene/sceneDoc';
import { uploadVariant } from '../upload';
import { IDLE, VariantSlot, formatBytes, type SlotState } from '../Uploader';
import type { StagedFile } from '../../../@types/upload.types';
import { Section } from './controls';

type Lighter = 'medium' | 'low';

/**
 * A space's lighter versions (2026-12-03): Medium and Low LCC exports of the same capture, for
 * ordinary laptops and integrated graphics (scenes.ts variantFor picks one per device). Each is
 * its own upload; the full scan (High) is never changed. They must come from the same Lixel
 * Studio project, so hotspots, collision and the floor plan line up on all three.
 */
export function QualitySection({ sceneId }: { sceneId: string }) {
  const splat = useSyncExternalStore(subscribeDoc, () => splatFor(sceneId), () => null);
  const [slots, setSlots] = useState<Record<Lighter, SlotState>>({ medium: IDLE, low: IDLE });
  if (!splat || (splat.format ?? 'lcc2') !== 'lcc2') return null; // a 3D model or 360 video loads as one file

  const upload = (tier: Lighter, files: StagedFile[]) => {
    if (!files.length) return;
    const set = (patch: Partial<SlotState>) => setSlots((s) => ({ ...s, [tier]: { ...s[tier], ...patch } }));
    set({ status: 'uploading', fileCount: files.length, progress: { bytesSent: 0, bytesTotal: files.reduce((n, f) => n + f.file.size, 0) }, error: undefined });
    uploadVariant(files, (progress) => set({ progress }))
      .then((result) => {
        if ((result.format ?? 'lcc2') !== 'lcc2') throw new Error('Pick a Lixel Studio LCC export (a folder with a .lcc2 and its data/ tiles), not a 3D model.');
        setLighterVariant(sceneId, tier, { assetId: result.assetId, meta: result.meta, bytes: result.bytes });
        set({ status: 'idle', progress: undefined });
      })
      .catch((e: unknown) => set({ status: 'error', error: e instanceof Error ? e.message : 'Upload failed.' }));
  };

  return (
    <Section title="Quality versions">
      <p className="ed2-fine">
        High is the full scan, for strong computers. Laptops load Medium and phones or integrated graphics
        load Low, when the space has them. Export the same capture again from Lixel Studio at a lower
        density for each. Save to keep a change.
      </p>
      <p className="ed2-fine"><b>High</b> · the uploaded scan{splat.variants.high.bytes ? `, ${formatBytes(splat.variants.high.bytes)}` : ''}</p>
      {(['medium', 'low'] as const).map((tier) => {
        const v = splat.variants[tier];
        return v && slots[tier].status !== 'uploading' ? (
          <p key={tier} className="ed2-fine ed2-row">
            <span><b>{tier === 'medium' ? 'Medium' : 'Low'}</b> · added{v.bytes ? `, ${formatBytes(v.bytes)}` : ''}</span>
            <button onClick={() => setLighterVariant(sceneId, tier, null)}>Remove</button>
          </p>
        ) : (
          <VariantSlot key={tier} tier={tier} state={slots[tier]} onFiles={(files) => upload(tier, files)} />
        );
      })}
    </Section>
  );
}
