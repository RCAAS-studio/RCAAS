'use client';

import { ask } from '../../components/ui/Ask';
import { useEffect, useRef, useState } from 'react';
import { filesFromDataTransfer, filesFromFileList, isPanoImageFile, isVideo360File, storeInProject, uploadImage360, uploadVariant, uploadVideo360 } from './upload';
import { createProperty, getScenes, saveScene, saveSiteDraft, setProjectFeatures, setProjectInfo, setProjectTheme, uploadProjectLogo } from '../../lib/api';
import { templateFor, type PlaceKind } from './siteTemplates';
import { PlaceKindPicker, StarterSummary } from './PlaceKindPicker';
import { BrandInfoFields, infoProblem } from './BrandInfoFields';
import { inkOn, paletteFromImage } from '../../lib/brandColor';
import { BRAND_FONTS, fontChoices, fontFamily } from '../../lib/brandFonts';
import type { BrandFont, ProjectInfo } from '../../@types/config.types';
import { blankSceneDoc } from '../scene/sceneDoc';
import { hydrateScenes } from '../scene/scenes';
import { formatBytes, freeSceneId, slugify, ModelNote, PICK_ACCEPT, SkippedNote, UpAxisSelect } from './Uploader';
import type { UpChoice } from './modelConvert';
import type { StagedFile, UploadProgress, UploadResult } from '../../@types/upload.types';

const TITLE_MAX = 80;
const DEFAULT_ACCENT = '#b08d57';
const LOGO_MAX = 2 * 1024 * 1024;
type Source = 'lcc2' | 'model' | 'video360' | 'image360';
const STEPS = ['Name and scan', 'Kind and brand'] as const;

/** "Bar_Restro" (a folder), "Bar_Restro.zip", "…/Bar_Restro.lcc2" or "Lobby.fbx" -> "Bar Restro". */
function nameFromUpload(files: StagedFile[]): string {
  const first = files[0]?.relPath ?? '';
  const raw = files.length === 1 ? first.split('/').pop()!.replace(/\.[^.]+$/, '')
    : first.includes('/') ? first.split('/')[0]
      : (files.find((f) => /\.(lcc2|fbx|glb|gltf|obj|ply)$/i.test(f.relPath))?.relPath ?? '').replace(/\.(lcc2|fbx|glb|gltf|obj|ply)$/i, '');
  return raw.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

const isVideo = (f: StagedFile) => isVideo360File(f.relPath);

/**
 * New project in two panels (2026-12-10, the owner's order): the name and its
 * first scan (optional; the upload runs on while the second panel is filled
 * in), then what kind of place it is and its brand, with Create. With a first
 * space the project opens with it loaded — never an empty viewer. The export goes through exactly the studio uploader's path
 * (chunked, resumable, validated server-side, §7.1) as the space's high
 * variant; medium/low can be added inside the project later.
 *
 * A 360 camera video (equirectangular MP4/MOV/WebM) is a space too: visitors
 * look round it (panoModel.ts). Raw INSV is refused with what to do instead.
 */
export function NewProjectDialog({ onClose }: { onClose: () => void }) {
  const [title, setTitle] = useState('');
  const [spaceName, setSpaceName] = useState('');
  const [kind, setKind] = useState<PlaceKind>('other');
  const [step, setStep] = useState(0);
  const [reached, setReached] = useState(0);
  const starter = templateFor(kind);
  const [source, setSource] = useState<Source>('lcc2');
  const [status, setStatus] = useState<'idle' | 'uploading' | 'done' | 'error'>('idle');
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [result, setResult] = useState<UploadResult | null>(null);
  const [uploadError, setUploadError] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [up, setUp] = useState<UpChoice>('auto');
  const [stage, setStage] = useState('');
  // The brand, set up with the project (saved once it exists; Branding changes it later).
  const [brand, setBrand] = useState('');
  const [accent, setAccent] = useState(DEFAULT_ACCENT);
  const [accentSet, setAccentSet] = useState(false);
  // The logo's own colours, and whether the brand colour was picked by hand (then a new logo won't change it).
  const [logoColours, setLogoColours] = useState<string[]>([]);
  const [logoNote, setLogoNote] = useState('');
  const [byHand, setByHand] = useState(false);
  const [font, setFont] = useState<BrandFont>('playfair');
  const [logo, setLogo] = useState<File | null>(null);
  const [logoUrl, setLogoUrl] = useState('');
  const [info, setInfo] = useState<ProjectInfo>({});
  const [brandInfoOpen, setBrandInfoOpen] = useState(false);
  const [createdId, setCreatedId] = useState('');
  // The first space: checked while the name is typed, stored in the project's own folder once it exists.
  const [spaceSaved, setSpaceSaved] = useState(false);
  const [storing, setStoring] = useState(false);
  const logoRef = useRef<HTMLInputElement>(null);
  useEffect(() => () => { if (logoUrl) URL.revokeObjectURL(logoUrl); }, [logoUrl]);
  const pickLogo = (f: File | undefined) => {
    if (!f) return;
    if (!/^image\/(png|jpeg|webp)$/.test(f.type)) return setCreateError('Use a PNG, JPEG or WebP image for the logo.');
    if (f.size > LOGO_MAX) return setCreateError('That logo is over 2 MB. Export it smaller.');
    setCreateError('');
    setLogo(f);
    setLogoUrl(URL.createObjectURL(f));
    paletteFromImage(f).then((p) => {
      setLogoColours(p.colours);
      setLogoNote(p.accent ? (byHand ? '' : 'Brand colour taken from your logo. Pick another any time.') : 'Your logo is black and white: pick a brand colour.');
      if (p.accent && !byHand) { setAccent(p.accent); setAccentSet(true); }
    }).catch(() => { setLogoColours([]); setLogoNote(''); });
  };
  const chooseColour = (c: string) => { setAccent(c); setAccentSet(true); setByHand(true); setLogoNote(''); };
  const folderRef = useRef<HTMLInputElement>(null);
  const zipRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLInputElement>(null);
  const photoRef = useRef<HTMLInputElement>(null);
  const uploadController = useRef<AbortController | null>(null);
  useEffect(() => () => uploadController.current?.abort(), []);
  const uploading = status === 'uploading';

  const close = async () => {
    if (uploading && !(await ask({ title: 'Pause the upload?', body: 'Pick the same files again to resume the upload or retrieve its result.', action: 'Pause and close', cancel: 'Keep uploading' }))) return;
    onClose();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }); // re-bound each render so `close` sees the current upload state

  const take = (files: StagedFile[]) => {
    if (!files.length || uploadController.current) return;
    const guess = nameFromUpload(files);
    const photo = source === 'image360' || (source === 'lcc2' && files.length === 1 && isPanoImageFile(files[0].relPath));
    const video = !photo && (source === 'video360' || (files.some(isVideo) && !files.some((f) => /\.(lcc2|zip|fbx|glb|gltf|obj|ply)$/i.test(f.relPath))));
    if ((photo && (files.length !== 1 || !isPanoImageFile(files[0].relPath))) ||
        (video && (files.length !== 1 || !isVideo(files[0])))) {
      setStatus('error');
      setUploadError(photo ? 'Choose one equirectangular JPEG, PNG or WebP panorama.' : 'Choose one equirectangular MP4, MOV or WebM video.');
      return;
    }
    if (photo || video) setSource(photo ? 'image360' : 'video360');
    if (guess && !spaceName.trim()) setSpaceName(guess);
    setStatus('uploading');
    setUploadError('');
    setResult(null);
    setProgress({ bytesSent: 0, bytesTotal: files.reduce((n, f) => n + f.file.size, 0) });
    const controller = new AbortController();
    const { signal } = controller;
    uploadController.current = controller;
    const upload = photo ? uploadImage360(files[0].file, setProgress, { hold: true, signal })
      : video ? uploadVideo360(files[0].file, setProgress, null, true, signal)
      : uploadVariant(files, setProgress, { up, onStage: setStage, hold: true, signal });
    upload
      .then((r) => { setResult(r); setStatus('done'); })
      .catch((e: unknown) => { setStatus('error'); setUploadError(signal.aborted ? 'Upload paused.' : e instanceof Error ? e.message : 'The upload failed. Try again.'); })
      .finally(() => { uploadController.current = null; setStage(''); });
  };

  const pick = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files?.length) take(filesFromFileList(e.target.files));
    e.target.value = '';
  };

  const canCreate = (!!createdId && !creating) || (!!title.trim() && !uploading && !creating && (status !== 'done' || !!spaceName.trim()));

  /** Store the checked upload in the project (its storage folder), then file it as the project's first space. */
  const placeFirstSpace = async (projectId: string) => {
    if (!result || spaceSaved) return;
    const stored = await storeInProject(result, projectId, () => setStoring(true));
    setStoring(false);
    const name = spaceName.trim() || starter.firstSpace;
    const id = freeSceneId(`${projectId}-${slugify(name)}`);
    const high = { assetId: stored.assetId, meta: stored.meta, bytes: stored.bytes };
    await saveScene(id, blankSceneDoc(id, name, { high }, projectId, stored.format ?? 'lcc2'), { createOnly: true });
    setSpaceSaved(true);
    hydrateScenes(await getScenes());
  };
  const firstSpaceWaits = !!createdId && !!result && !spaceSaved;

  const create = async () => {
    if (firstSpaceWaits) {
      // the project exists; only its first space failed: try that again (storing is safe to repeat)
      setCreating(true);
      setCreateError('');
      try {
        await placeFirstSpace(createdId);
        location.assign(`/studio/${createdId}/edit`);
      } catch (e) {
        setStoring(false);
        setCreateError(`The first space still didn’t save (${e instanceof Error ? e.message : 'unknown error'}). Try again, or open the project and add it from its home.`);
        setCreating(false);
      }
      return;
    }
    if (createdId) { location.assign(`/studio/${createdId}`); return; }
    const problem = infoProblem(info);
    if (problem) { setCreateError(problem); return; }
    setCreating(true);
    setCreateError('');
    let made = '';
    try {
      const p = await createProperty(title, kind);
      if (!p) throw new Error('The server did not confirm the project. Try again.');
      made = p.id;
      // The project exists now. Every later step runs even if one fails (a failed brand
      // used to skip the starter and the uploaded space), and the message names what didn't save.
      const missed: string[] = [];
      try {
        const name = brand.trim();
        await setProjectTheme(p.id, { ...(name ? { brand: name } : {}), ...(accentSet ? { accent } : {}), font });
        if (logo) await uploadProjectLogo(p.id, logo);
        const filled = Object.fromEntries(Object.entries(info).filter(([, v]) => v?.trim())) as ProjectInfo;
        if (Object.keys(filled).length) await setProjectInfo(p.id, filled);
      } catch (e) {
        missed.push(`its brand (${e instanceof Error ? e.message : 'unknown error'}; set it in ⋯ → Branding)`);
      }
      if (starter.site) await saveSiteDraft(p.id, starter.site).catch(() => missed.push(`the ${starter.label.toLowerCase()} website sections (choose the kind again on its home)`));
      if (starter.features) await setProjectFeatures(p.id, starter.features).catch(() => missed.push('which features it uses (switch them on its home)'));
      await placeFirstSpace(p.id);
      if (missed.length) {
        setCreatedId(p.id);
        setCreating(false);
        setCreateError(`The project was made, but ${missed.join(' and ')} didn’t save. Open it to finish.`);
        return;
      }
      location.assign(result ? `/studio/${p.id}/edit` : `/studio/${p.id}`); // its first space to work on, else its home
    } catch (e) {
      setStoring(false);
      const why = e instanceof Error ? e.message : 'unknown error';
      // made but its first space failed: a second Create would make a second project of the same name
      if (made) setCreatedId(made);
      // not made: nothing was filed anywhere; the upload stays checked and unfiled, ready for the next Create
      setCreateError(made ? `The project was made, but its first space didn’t save (${why}). Try again, or open the project and add the space from its home.` : e instanceof Error ? e.message : 'Could not create the project. Try again.');
      setCreating(false);
    }
  };

  const pct = progress?.bytesTotal ? Math.round((progress.bytesSent / progress.bytesTotal) * 100) : 0;
  const uploadLine = stage ? `Converting: ${stage}…` : progress?.phase === 'processing' ? 'Uploaded. Checking it on the server…' : `Uploading… ${pct}%`;

  // Two panels: the name and its scan, then the kind and the brand (Create is on the second).
  const firstOk = !!title.trim() && !(status === 'done' && !spaceName.trim());
  const [dir, setDir] = useState<'next' | 'back' | ''>('');
  const go = (to: number) => {
    if (createdId || to === step || (to > step && !firstOk)) return;
    setCreateError('');
    setDir(to > step ? 'next' : 'back');
    setStep(to);
    setReached((r) => Math.max(r, to));
  };
  const headingRef = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  useEffect(() => { if (moved.current) headingRef.current?.focus(); moved.current = true; }, [step]);
  const nextLabel = status === 'done' || uploading ? 'Next' : 'Next: no scan yet';
  const firstSpaceLine = uploading ? `First space: ${uploadLine}`
    : status === 'done' ? `First space: ${spaceName.trim() || starter.firstSpace}, ready`
      : status === 'error' ? 'The first space didn’t upload. Go back to try again.' : 'No first space: add spaces from the project’s home.';

  const brandPreview = (
    <div className="np-brand-preview" style={{ '--acc': accent, '--acc-ink': inkOn(accent), '--face': fontFamily(font) } as React.CSSProperties}>
      {/* eslint-disable-next-line @next/next/no-img-element -- a local preview of the chosen file */}
      {logoUrl ? <img src={logoUrl} alt="" /> : <span className="np-brand-mark">{(brand || title || 'B').trim()[0]}</span>}
      <span className="np-brand-name">{brand || title || 'Your brand'}</span>
      <span className="np-brand-pill">Start virtual tour</span>
    </div>
  );

  return (
    <div className="np-scrim">
      <div className="np" role="dialog" aria-modal="true" aria-labelledby="np-title">
        <header className="np-head">
          <div>
            <h2 id="np-title">New project</h2>
            <p>Two short steps. Only the name is needed; everything else can be changed later.</p>
          </div>
          <button className="np-x" onClick={close} aria-label="Close">✕</button>
        </header>

        <ol className="np-steps" aria-label="Steps">
          {STEPS.map((label, i) => (
            <li key={label} className={i === step ? 'is-on' : i <= reached ? 'is-done' : ''}>
              <button type="button" onClick={() => go(i)} disabled={!!createdId || i > reached} aria-current={i === step ? 'step' : undefined}>
                <b aria-hidden>{i < step ? '✓' : i + 1}</b>{label}
              </button>
            </li>
          ))}
        </ol>

        <div className="np-body">
          {step === 0 && (
            <section key="name" className={`np-main np-step np-from-${dir}`}>
              <h3 ref={headingRef} tabIndex={-1}>Name the project and add its first scan</h3>
              <label className="np-field">
                <span>Project name <b aria-hidden>*</b></span>
                <input
                  value={title} maxLength={TITLE_MAX} autoFocus placeholder="Basera Boutique Hotel"
                  onChange={(e) => setTitle(e.target.value)}
                />
                <small>The client or place, as you will look for it. {title.length}/{TITLE_MAX}</small>
              </label>
              <div className="np-part">
              <h4>First space <small className="np-optional">optional</small></h4>
              <div className="np-sources" role="radiogroup" aria-label="What are you uploading?">
                <button
                  role="radio" aria-checked={source === 'lcc2'} className={`np-source ${source === 'lcc2' ? 'on' : ''}`}
                  onClick={() => setSource('lcc2')} disabled={uploading}
                >
                  <span className="np-source-ic" aria-hidden>
                    <svg viewBox="0 0 24 24"><path d="M12 3 3 8l9 5 9-5-9-5Z" /><path d="m3 13 9 5 9-5" /></svg>
                  </span>
                  <span className="np-source-txt">
                    <b>Lixel Studio export</b>
                    <span>LCC2 folder or .zip</span>
                  </span>
                </button>
                <button type="button" role="radio" aria-checked={source === 'image360'} className={`np-source ${source === 'image360' ? 'on' : ''}`}
                  onClick={() => setSource('image360')} disabled={uploading}>
                  <span className="np-source-ic" aria-hidden>
                    <svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="3" /><path d="m3 15 5-5 5 5 3-3 5 5" /></svg>
                  </span>
                  <span className="np-source-txt"><b>360 photo</b><span>JPEG · PNG · WebP, 2:1</span></span>
                </button>
                <button
                  role="radio" aria-checked={source === 'model'} className={`np-source ${source === 'model' ? 'on' : ''}`}
                  onClick={() => setSource('model')} disabled={uploading}
                >
                  <span className="np-source-ic" aria-hidden>
                    <svg viewBox="0 0 24 24"><path d="M12 2 3 7v10l9 5 9-5V7l-9-5Z" /><path d="m3 7 9 5 9-5M12 12v10" /></svg>
                  </span>
                  <span className="np-source-txt">
                    <b>3D model</b>
                    <span>FBX · OBJ · PLY · GLB</span>
                  </span>
                </button>
                <button
                  role="radio" aria-checked={source === 'video360'} className={`np-source ${source === 'video360' ? 'on' : ''}`}
                  onClick={() => setSource('video360')} disabled={uploading}
                >
                  <span className="np-source-ic" aria-hidden>
                    <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18" /></svg>
                  </span>
                  <span className="np-source-txt">
                    <b>360 camera video</b>
                    <span>MP4 · MOV · WebM, 360°</span>
                  </span>
                </button>
              </div>

              <div
                className={`np-drop ${dragOver ? 'is-over' : ''} ${status === 'done' ? 'is-done' : ''}`}
                onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                onDragLeave={() => setDragOver(false)}
                onDrop={async (e) => { e.preventDefault(); setDragOver(false); take(await filesFromDataTransfer(e.dataTransfer.items)); }}
              >
                {status === 'idle' && (
                  <>
                    <span className="np-drop-ic" aria-hidden>
                      <svg viewBox="0 0 24 24"><path d="M12 16V4M7 9l5-5 5 5" /><path d="M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3" /></svg>
                    </span>
                    {source === 'image360' ? (
                      <>
                        <p className="np-drop-title">Drop the 360 photo here or <button className="np-link" onClick={() => photoRef.current?.click()}>pick it</button></p>
                        <p className="np-drop-sub">One equirectangular photo, twice as wide as it is tall and up to 60 MB.</p>
                      </>
                    ) : source === 'video360' ? (
                      <>
                        <p className="np-drop-title">
                          Drop the 360 video here or <button className="np-link" onClick={() => videoRef.current?.click()}>pick it</button>
                        </p>
                        <p className="np-drop-sub">
                          One equirectangular video (twice as wide as it is tall), as your camera&apos;s app exports it.
                          Visitors look round it from where it was filmed. From an Insta360, export a 360 MP4 first: raw INSV isn&apos;t one picture yet.
                        </p>
                      </>
                    ) : source === 'model' ? (
                      <>
                        <p className="np-drop-title">
                          Drop the model here or <button className="np-link" onClick={() => zipRef.current?.click()}>pick files</button>
                        </p>
                        <p className="np-drop-sub">
                          An .fbx, .obj (with its .mtl), .ply or .glb, with its textures. It is converted here, upright and compressed.{' '}
                          <button className="np-link" onClick={() => folderRef.current?.click()}>Pick its folder instead</button>
                        </p>
                      </>
                    ) : (
                      <>
                        <p className="np-drop-title">
                          Drop the export folder here or <button className="np-link" onClick={() => folderRef.current?.click()}>browse</button>
                        </p>
                        <p className="np-drop-sub">
                          The whole folder Lixel Studio made: the .lcc2 index and its data tiles.{' '}
                          <button className="np-link" onClick={() => zipRef.current?.click()}>Pick a .zip instead</button>
                        </p>
                      </>
                    )}
                  </>
                )}
                {uploading && (
                  <div className="np-progress">
                    <p className="np-drop-title" aria-live="polite">{uploadLine}</p>
                    <div className="np-bar"><div style={{ width: `${pct}%` }} /></div>
                    <p className="np-drop-sub">
                      {formatBytes(progress?.bytesSent ?? 0)} of {formatBytes(progress?.bytesTotal ?? 0)}. You can go on to the next step while it uploads.
                      A dropped connection resumes where it stopped; after a reload, pick the same files again to continue.
                    </p>
                  </div>
                )}
                {status === 'done' && result && (
                  <>
                    <span className="np-drop-ic is-ok" aria-hidden>✓</span>
                    <p className="np-drop-title">{result.format === 'image360' ? '360 photo uploaded' : result.format === 'video360' ? '360 video uploaded' : result.format && result.format !== 'lcc2' ? 'Model uploaded' : 'Export uploaded'}</p>
                    <p className="np-drop-sub">
                      <SkippedNote result={result} />
                      {result.splatCount !== null && <>{(result.splatCount / 1e6).toFixed(1)}M splats · </>}
                      {result.converted ? <><ModelNote result={result} />{' '}</> : <>{formatBytes(result.bytes)} · {result.fileCount} {result.fileCount === 1 ? 'file' : 'files'} ·{' '}</>}
                      <button className="np-link" onClick={() => (source === 'image360' ? photoRef : source === 'video360' ? videoRef : folderRef).current?.click()}>Replace</button>
                    </p>
                  </>
                )}
                {status === 'error' && (
                  <>
                    <p className="np-drop-title">That didn&apos;t upload</p>
                    <p className="np-err">{uploadError}</p>
                    <p className="np-drop-sub">
                      {source === 'image360'
                        ? <button className="np-link" onClick={() => photoRef.current?.click()}>Pick a 360 photo</button>
                        : source === 'video360'
                        ? <button className="np-link" onClick={() => videoRef.current?.click()}>Pick another video</button>
                        : <>
                          <button className="np-link" onClick={() => folderRef.current?.click()}>Pick the folder again</button>
                          {' or '}<button className="np-link" onClick={() => zipRef.current?.click()}>a .zip</button>
                        </>}
                    </p>
                  </>
                )}
              </div>

              {source === 'model' && <UpAxisSelect value={up} onChange={setUp} />}

              <label className="np-field np-space-name">
                <span>Name of this space{status === 'done' && <b aria-hidden> *</b>}</span>
                <input value={spaceName} maxLength={TITLE_MAX} placeholder={starter.firstSpace} onChange={(e) => setSpaceName(e.target.value)} />
                <small>Named from the upload; change it if you like. No scan yet? Go on without one and add spaces from the project’s home.</small>
              </label>
              </div>
            </section>
          )}

          {step === 1 && (
            <section key="kind" className={`np-main np-step np-from-${dir}`}>
              <h3 ref={headingRef} tabIndex={-1}>What kind of place is {title.trim() || 'it'}?</h3>
              <div className="np-field">
                <PlaceKindPicker value={kind} onChange={setKind} />
                <StarterSummary kind={kind} />
              </div>
              <div className="np-part">
              <h4>Brand <small className="np-optional">optional</small></h4>
              <p className="np-note">How the tour and website look to visitors. Branding on the project changes it later.</p>
              {brandPreview}
              <div className="np-brand-row">
                <button type="button" className="np-link-btn" onClick={() => logoRef.current?.click()}>{logo ? 'Change logo…' : 'Upload logo…'}</button>
                {logo && <button type="button" className="np-link-btn" onClick={() => { setLogo(null); setLogoUrl(''); setLogoColours([]); setLogoNote(''); }}>Remove</button>}
              </div>
              <label className="np-field">
                <span>Brand name</span>
                <input value={brand} maxLength={80} placeholder={title || 'Shown on tours and the website'} onChange={(e) => setBrand(e.target.value)} />
              </label>
              <div className="np-brand-row">
                <label className="np-field np-field-colour">
                  <span>Brand colour</span>
                  <span className="np-colour">
                    <input type="color" value={accent} onChange={(e) => chooseColour(e.target.value)} aria-label="Brand colour" />
                    <code>{accent}</code>
                  </span>
                </label>
                <label className="np-field">
                  <span>Heading font</span>
                  <select className="np-select" value={font} onChange={(e) => setFont(e.target.value as BrandFont)}>
                    {fontChoices().map((f) => <option key={f} value={f} style={{ fontFamily: BRAND_FONTS[f][1] }}>{BRAND_FONTS[f][0]}</option>)}
                  </select>
                </label>
              </div>
              {logoColours.length > 0 && (
                <div className="np-swatches" role="group" aria-label="Colours in your logo">
                  <small>From your logo</small>
                  {logoColours.map((c) => (
                    <button key={c} type="button" className={`np-swatch${c === accent ? ' is-on' : ''}`} style={{ background: c }}
                      aria-label={`Use ${c}`} aria-pressed={c === accent} title={c} onClick={() => chooseColour(c)} />
                  ))}
                </div>
              )}
              {logoNote && <small className="np-note">{logoNote}</small>}
              <div className="np-more">
                <button
                  type="button" className="np-more-toggle"
                  aria-expanded={brandInfoOpen} aria-controls="np-brand-info"
                  onClick={() => setBrandInfoOpen((open) => !open)}
                >
                  <span className="np-more-arrow" aria-hidden="true">▸</span>
                  <span>Brand information <small>optional</small></span>
                </button>
                <div id="np-brand-info" hidden={!brandInfoOpen}>
                  <p className="np-note">Shown on the project’s website: how guests reach you, and a word about you.</p>
                  <BrandInfoFields value={info} onChange={setInfo} />
                </div>
              </div>
              </div>
              {createError && <p className="np-err" role="alert">{createError}</p>}
            </section>
          )}
        </div>

        <footer className="np-foot">
          {step > 0 && !createdId && <button type="button" className="np-back" onClick={() => go(step - 1)}>Back</button>}
          <p className="np-note" aria-live="polite">
            {step === 0 ? (createError ? <span className="np-err">{createError}</span> : uploading ? 'The upload goes on while you fill in the next step.' : `Step 1 of ${STEPS.length}`)
              : firstSpaceLine}
          </p>
          {step === 0
            ? <button type="button" className="np-create" disabled={!firstOk} onClick={() => go(1)}>{nextLabel}</button>
            : <button type="button" className="np-create" disabled={!canCreate} onClick={create}>
              {creating ? (storing ? 'Storing the scan…' : 'Creating…') : firstSpaceWaits ? 'Try the first space again' : createdId ? 'Open the project' : uploading ? 'Waiting for the upload…' : status === 'done' ? 'Create project' : 'Create empty project'}
            </button>}
        </footer>

        <input
          ref={folderRef} type="file" multiple hidden onChange={pick}
          // @ts-expect-error -- webkitdirectory has no React prop type, but the DOM attribute works
          webkitdirectory=""
        />
        <input ref={zipRef} type="file" accept={PICK_ACCEPT} multiple hidden onChange={pick} />
        <input ref={videoRef} type="file" accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.m4v,.webm,.insv" hidden onChange={pick} />
        <input ref={photoRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={pick} />
        <input ref={logoRef} type="file" hidden accept="image/png,image/jpeg,image/webp"
          onChange={(e) => { pickLogo(e.target.files?.[0]); e.target.value = ''; }} />
      </div>
    </div>
  );
}
