'use client';

import { copyHotspotId, hotspotsFor, setHotspots } from '../../scene/sceneDoc';
import { HotspotIcon } from '../../hotspots/HotspotIcon';
import { ask, toast } from '../../../components/ui/Ask';
import type { Hotspot } from '../../../@types/hotspot.types';
import { Section, Slider } from './controls';

/** One change to several hotspots as ONE store write, so it is one undo step (history.ts). */
function rewrite(sceneId: string, ids: string[], change: (h: Hotspot) => Hotspot) {
  const picked = new Set(ids);
  setHotspots(sceneId, hotspotsFor(sceneId).map((h) => (picked.has(h.id) ? change(structuredClone(h)) : h)));
}

/** Ctrl/⌘/Shift-click: the group after adding or taking out one hotspot; one left is a plain selection. */
export function togglePicked(picked: string[], selected: string | null, id: string): { picked: string[]; selected: string | null } {
  const base = picked.length ? picked : selected ? [selected] : [];
  const next = base.includes(id) ? base.filter((x) => x !== id) : [...base, id];
  return next.length > 1 ? { picked: next, selected: null } : { picked: [], selected: next[0] ?? null };
}

/**
 * Several hotspots selected (Ctrl, ⌘ or Shift with a click, in the tree or the view; 2026-12-18).
 * Only what every kind of hotspot has: the visitor label's reveal and the trigger radius, plus
 * duplicate and delete. Positions, destinations, bookings and content stay as they are; no group
 * move, turn or scale. Each action is one undo step.
 */
export function HotspotGroupInspector({ sceneId, ids, onPick, onClear, onDuplicated }: {
  sceneId: string; ids: string[];
  onPick: (id: string) => void; onClear: () => void; onDuplicated: (ids: string[]) => void;
}) {
  const picked = hotspotsFor(sceneId).filter((h) => ids.includes(h.id));
  if (picked.length < 2) return null;
  const reveals = new Set(picked.map((h) => h.payload?.reveal ?? 'auto'));
  const reveal = reveals.size === 1 ? [...reveals][0] : 'mixed';
  const radii = new Set(picked.map((h) => h.radius));
  const radius = radii.size === 1 ? picked[0].radius : null;

  const remove = async () => {
    if (!(await ask({ title: `Delete ${picked.length} hotspots?`, body: `${picked.map((h) => h.label || 'Untitled').join(', ')}. Undo (Ctrl+Z) brings them all back.`, action: `Delete ${picked.length} hotspots`, danger: true }))) return;
    const gone = new Set(ids);
    setHotspots(sceneId, hotspotsFor(sceneId).filter((h) => !gone.has(h.id)));
    toast(`Deleted ${picked.length} hotspots.`);
    onClear();
  };
  const duplicate = () => {
    // copies sit 25 cm to the side, so they don't hide the originals; everything else is the same
    const copies = picked.map((h) => ({ ...structuredClone(h), id: copyHotspotId(sceneId), label: `${h.label || 'Untitled'} (copy)`,
      position: [Math.round((h.position[0] + 0.25) * 1000) / 1000, h.position[1], h.position[2]] as Hotspot['position'] }));
    setHotspots(sceneId, [...hotspotsFor(sceneId), ...copies]);
    onDuplicated(copies.map((c) => c.id));
  };

  return (
    <>
      <Section title={`${picked.length} hotspots selected`}>
        <ul className="ed2-group-list">
          {picked.map((h) => (
            <li key={h.id}>
              <button type="button" onClick={() => onPick(h.id)} title="Select only this one">
                <HotspotIcon type={h.type} /> <span>{h.label || `Untitled ${h.type}`}</span>
              </button>
            </li>
          ))}
        </ul>
        <p className="ed2-muted ed2-fine">Ctrl, ⌘ or Shift with a click adds or removes one. Esc clears.</p>
      </Section>

      <Section title="Name label for visitors">
        <select className="ed2-name" aria-label="Name label for visitors" value={reveal}
          onChange={(e) => {
            const v = e.target.value;
            if (v === 'mixed') return;
            rewrite(sceneId, ids, (h) => {
              const payload = { ...h.payload };
              if (v === 'auto') delete payload.reveal; else payload.reveal = v as 'near' | 'always';
              return { ...h, payload };
            });
          }}>
          {reveal === 'mixed' && <option value="mixed">Mixed: choose one for all</option>}
          <option value="auto">On hover or aim (default)</option>
          <option value="near">Only within 1 m</option>
          <option value="always">Always, at any distance</option>
        </select>
      </Section>

      <Section title="Trigger radius">
        {radius === null && <p className="ed2-muted ed2-fine">They differ now; moving the slider sets all of them.</p>}
        <Slider label="Trigger radius" value={radius ?? picked[0].radius} min={0.1} max={3} step={0.05} unit="m"
          onChange={(x) => rewrite(sceneId, ids, (h) => ({ ...h, radius: x }))} />
      </Section>

      <div className="ed2-row ed2-viewactions">
        <button onClick={duplicate} title="Copies 25 cm to the side, with the same content">Duplicate</button>
        <button onClick={onClear}>Clear selection</button>
        <button className="ed2-del" onClick={remove}>Delete {picked.length}</button>
      </div>
    </>
  );
}
