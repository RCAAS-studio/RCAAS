'use client';
import { useEffect, useReducer, useState } from 'react';
import { Slider, Segmented, Toggle } from '@/features/studio/editor/controls';
import { PublishButton } from '@/features/studio/publishing/PublishButton';
import { reloadDraft } from '@/features/studio/draftActions';
import { setLook, collidersFor, subscribeDoc, setHotspots, hotspotsFor, pictureFor } from '@/features/scene/sceneDoc';
import { newSessionViewpoint, liveViewpoints, subscribeViewpoints, removeWaypointFrom, updateSessionViewpoint } from '@/features/scene/viewpoints';
import { watchHistory } from '@/features/studio/history';
import { HotspotGroupInspector, togglePicked } from '@/features/studio/editor/HotspotGroupInspector';
import { TrackTimeline } from '@/features/studio/editor/TrackTimeline';
import { hydrateScenes, renameScene } from '@/features/scene/scenes';
import { SceneTree } from '@/features/studio/editor/SceneTree';
import { HotspotInspector } from '@/features/studio/editor/HotspotInspector';
import { ColliderInspector } from '@/features/studio/editor/ColliderInspector';
import { TrackInspector } from '@/features/studio/editor/TrackInspector';
import { NewProjectDialog } from '@/features/studio/NewProjectDialog';
import { CoverDialog } from '@/features/studio/CoverPicker';
import { PictureSection } from '@/features/studio/editor/PictureSection';
import type { EditorApi, ViewerState } from '@/@types/app.types';
import type { Hotspot } from '@/@types/hotspot.types';
import type { Viewpoint } from '@/@types/viewpoint.types';
import type { Selection } from '@/features/studio/editor/types';
import '@/features/studio/editor.css';
import '@/features/studio/home.css';

/** Copied into an isolated checkout by browser-test-server; never a real app route. */
export default function StudioFixture() {
  const [ready, setReady] = useState(false);
  const [newProject, setNewProject] = useState(false);
  const [error, setError] = useState('');
  const [height, setHeight] = useState(1.5);
  const [mode, setMode] = useState('walk');
  const [audio, setAudio] = useState(false);
  const [imagery, setImagery] = useState(false);
  useEffect(() => { reloadDraft('fixture').then(() => setReady(true)).catch(error => setError(error.message)); }, []);
  return <main className="ed2" style={{ height: '100dvh', overflow: 'auto', padding: 24 }}>
    <div style={{ width: 'min(100%, 420px)' }}>
      <h1>Studio control fixture</h1>
      <button onClick={() => setNewProject(true)}>Open new project</button>
      {newProject && <NewProjectDialog onClose={() => setNewProject(false)} />}
      {error && <p role="alert">{error}</p>}
      {ready ? <p data-testid="fixture-ready">Draft loaded</p> : <p>Loading fixture</p>}
      <Slider label="Eye level" unit="m" value={height} min={0.5} max={3} typedMax={6} step={0.1} onChange={setHeight} />
      <output data-testid="height">{height}</output>
      <Segmented value={mode} options={['walk', 'fly'].map(value => [value, value] as const)} onChange={setMode} />
      <output data-testid="mode">{mode}</output>
      <Toggle label="Audio" value={audio} onChange={setAudio} />
      <output data-testid="audio">{String(audio)}</output>
      <button disabled={!ready} onClick={() => setLook('fixture', { brightness: 1.2 })}>Make unsaved change</button>
      {ready && <PublishButton sceneId="fixture" />}
      {ready && <button onClick={() => setImagery(true)}>Inspect independent pictures</button>}
      {imagery && <ImageryFixture />}
      {ready && <InspectorFixture />}
    </div>
  </main>;
}

function syntheticPicture() {
  const canvas = document.createElement('canvas');
  canvas.width = 800; canvas.height = 400;
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#b08d57'; context.fillRect(0, 0, 800, 400);
  return canvas.toDataURL('image/jpeg');
}

function ImageryFixture() {
  const [cover, setCover] = useState(false);
  const [saved, setSaved] = useState(0);
  const [, bump] = useReducer(n => n + 1, 0);
  const [trackPic, setTrackPic] = useState('');
  useEffect(() => {
    const pic = syntheticPicture();
    newSessionViewpoint('picture-fixture', { label: 'Entrance', seconds: 4, path: [{ pos: [0, 1, 0], look: [0, 1, 1] }], thumb: pic });
    setTrackPic(pic);
    return subscribeDoc(bump);
  }, []);
  return <div data-testid="imagery">
    <button onClick={() => setCover(true)} disabled={!trackPic}>Choose project cover</button>
    {cover && <CoverDialog project={{ id: 'fixture-project', version: 1, title: 'Synthetic project', createdAt: '', ownerId: null, members: [] }}
      spaces={[{ id: 'picture-fixture', title: 'Synthetic lobby', live: true, pic: trackPic }]}
      onClose={() => setCover(false)} onSaved={() => setSaved(n => n + 1)} />}
    <PictureSection sceneId="picture-fixture" editor={{ snapshot: syntheticPicture } as EditorApi} />
    <output data-testid="cover-saves">{saved}</output>
    <output data-testid="picture-mode">{pictureFor('picture-fixture') ? 'Independent picture' : 'Automatic picture'}</output>
    <output data-testid="track-intact">{String(liveViewpoints('picture-fixture')[0]?.thumb === trackPic)}</output>
  </div>;
}

/** The renderer bridge is mocked; these are the actual hierarchy and inspectors. */
function InspectorFixture() {
  const [, bump] = useReducer(n => n + 1, 0);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [panel, setPanel] = useState<'hotspot' | 'track' | 'collider' | 'group'>('hotspot');
  const [commands, setCommands] = useState<string[]>([]);
  const [hotspot, setHotspot] = useState<Hotspot>({ id: 'hs_fixture', type: 'text', label: 'Welcome hotspot', position: [1, 2, 3], radius: 1, payload: { text: 'Original welcome', url: 'https://example.test/preserved' }, occludedBy: 'geometry' });
  const [track, setTrack] = useState<Viewpoint>({ id: 'track_fixture', label: 'Lobby track', seconds: 4, session: true, path: [{ pos: [0, 1, 0], look: [0, 1, 1] }, { pos: [2, 1, 0], look: [2, 1, 1] }] });
  useEffect(() => {
    hydrateScenes([{ id: 'fixture', title: 'Fixture lobby', building: 'Main', floor: 'Ground' }]);
    bump();
    return subscribeDoc(bump);
  }, []);
  const record = (name: string, ...args: unknown[]) => setCommands(items => [...items, JSON.stringify([name, ...args])]);
  const editor = new Proxy({
    updateHotspot: (_id: string, patch: Partial<Hotspot>) => setHotspot(value => ({ ...value, ...patch })),
    renameView: (_id: string, label: string) => setTrack(value => ({ ...value, label })),
    setViewSeconds: (_id: string, seconds: number) => setTrack(value => ({ ...value, seconds })),
  }, { get: (target, key) => key in target ? target[key as keyof typeof target] : (...args: unknown[]) => record(String(key), ...args) }) as EditorApi;
  const state = { activeId: 'fixture', select: (id: string) => record('selectScene', id) } as ViewerState;
  const collider = collidersFor('fixture')[0];
  return <>
    {/* Lay out isolated components in flow; production positions this panel over the canvas. */}
    <style>{'.ed2 :is([data-testid="hierarchy"], [data-testid="group"]) .ed2-left { position: static; display: block; width: 100%; }'}</style>
    <div data-testid="hierarchy">
      <SceneTree state={state} tracks={[track]} hotspots={[hotspot]} colliders={collider ? [collider] : []} sel={selection}
        onSelect={setSelection} onAddTrack={() => record('addTrack')} onAddHotspot={type => record('addHotspot', type)}
        onAddCollider={() => record('addCollider')} onNewSpace={() => record('newSpace')}
        onRename={(id, name) => { renameScene(id, name); bump(); }} />
      <output data-testid="selection">{JSON.stringify(selection)}</output>
    </div>
    <nav aria-label="Fixture inspector">
      <button onClick={() => setPanel('hotspot')}>Inspect hotspot</button>
      <button onClick={() => setPanel('track')}>Inspect track</button>
      <button onClick={() => setPanel('collider')}>Inspect collider</button>
      <button onClick={() => setTrack(value => ({ ...value, session: false }))}>Use baked track</button>
      <button onClick={() => setPanel('group')}>Inspect group and timeline</button>
    </nav>
    <div data-testid="inspector">
      {panel === 'hotspot' && <HotspotInspector ed={editor} hs={hotspot} activeId="fixture" onDelete={() => record('deleteHotspot')} onAddTable={() => record('addTable')} />}
      {panel === 'track' && <TrackInspector ed={editor} track={track} sceneId="fixture" onDelete={() => record('deleteTrack')} onBump={bump} />}
      {panel === 'collider' && collider && <ColliderInspector ed={editor} c={collider} sceneId="fixture" onDelete={() => record('deleteCollider')} />}
    </div>
    {panel === 'group' && <GroupFixture editor={editor} state={state} record={record} />}
    <output data-testid="hotspot-doc">{JSON.stringify(hotspot)}</output>
    <output data-testid="collider-doc">{JSON.stringify(collider)}</output>
    <output data-testid="track-doc">{JSON.stringify(track)}</output>
    <output data-testid="commands">{commands.join('\n')}</output>
  </>;
}

/** Multi-select and the track timeline on the real scene stores, with undo watching them. */
function GroupFixture({ editor, state, record }: { editor: EditorApi; state: ViewerState; record: (name: string, ...args: unknown[]) => void }) {
  const [, bump] = useReducer(n => n + 1, 0);
  const [picked, setPicked] = useState<string[]>([]);
  const [selection, setSelection] = useState<Selection | null>(null);
  useEffect(() => {
    const at = (x: number) => [x, 1.5, 2] as [number, number, number];
    setHotspots('fixture', [
      { id: 'hs_a', type: 'text', label: 'Reception', position: at(0), radius: 1, payload: { text: 'Front desk' } },
      { id: 'hs_b', type: 'portal', label: 'To the garden', position: at(2), radius: 1.5, payload: { target: 'garden' } },
      { id: 'hs_c', type: 'link', label: 'Menu', position: at(4), radius: 1, payload: { url: 'https://example.test/menu' } },
    ] as Hotspot[]);
    newSessionViewpoint('fixture', { label: 'Timeline track', seconds: 6, path: [0, 1, 2].map(i => ({ pos: [i, 1.6, 0], look: [i, 1.6, 1] })) as Viewpoint['path'] });
    const offs = [subscribeDoc(bump), subscribeViewpoints(bump), watchHistory('fixture')];
    return () => offs.forEach(off => off());
  }, []);
  const hotspots = hotspotsFor('fixture');
  const track = liveViewpoints('fixture').find(v => v.label === 'Timeline track');
  // the camera is mocked: edits that need it are recorded, the rest go to the real store
  const ed = new Proxy(editor, { get: (target, key) => key === 'removeWpFrom' ? (id: string, i: number) => removeWaypointFrom('fixture', id, i)
    : key === 'setViewSeconds' ? (id: string, seconds: number) => updateSessionViewpoint('fixture', id, { seconds })
    : key in target ? target[key as keyof EditorApi] : (...args: unknown[]) => record(String(key), ...args) }) as EditorApi;
  const toggle = (id: string) => {
    const next = togglePicked(picked, selection?.type === 'hotspot' ? selection.id : null, id);
    setPicked(next.picked);
    setSelection(next.selected ? { type: 'hotspot', id: next.selected } : null);
  };
  return <div data-testid="group">
    <SceneTree state={state} tracks={track ? [track] : []} hotspots={hotspots} colliders={[]} sel={selection}
      onSelect={value => { setSelection(value); setPicked([]); }} onAddTrack={() => record('addTrack')} onAddHotspot={() => record('addHotspot')}
      onAddCollider={() => record('addCollider')} onNewSpace={() => record('newSpace')} onRename={() => {}} picked={picked} onTogglePick={toggle} />
    <HotspotGroupInspector sceneId="fixture" ids={picked} onPick={id => { setPicked([]); setSelection({ type: 'hotspot', id }); }}
      onClear={() => setPicked([])} onDuplicated={setPicked} />
    {track && <TrackTimeline ed={ed} track={track} sceneId="fixture" />}
    <output data-testid="group-hotspots">{JSON.stringify(hotspots)}</output>
    <output data-testid="group-picked">{JSON.stringify(picked)}</output>
    <output data-testid="timeline-track">{JSON.stringify(track ?? null)}</output>
  </div>;
}
