/**
 * A 360 photo (2026-12-08) or 360 camera video as a space: the
 * equirectangular picture sits on the inside of a sphere that stays centred
 * on the camera, like a sky. Looking round works in every mode; nothing walks
 * off-centre and stretches the picture (useSceneManager also holds walking
 * speed at 0 for these).
 *
 * Returns the same handle as meshModel.ts, so the studio, hotspots, the
 * author transform (turn it to face the right way) and the tour treat it
 * like any space. It has no floor or walls to collide with.
 *
 * The video is muted (visitors' sound rules: nothing plays sound before a
 * tap) and streams by byte range; the first frame shows once enough of the
 * file has arrived to draw it. If the browser holds back autoplay, the
 * first tap anywhere starts it.
 */
import * as THREE from 'three';
import type { MeshModel } from './meshModel';

const RADIUS = 40; // m: well inside the camera's far plane

export function loadPanoVideo(url: string, signal: AbortSignal): Promise<MeshModel> {
  signal.throwIfAborted();
  const video = document.createElement('video');
  video.crossOrigin = 'anonymous';
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  video.setAttribute('webkit-playsinline', '');
  video.preload = 'auto';
  video.src = url;

  return new Promise((resolve, reject) => {
    const release = (error: unknown) => {
      cleanup();
      video.removeAttribute('src');
      video.load();
      reject(error);
    };
    const fail = () => release(new Error(`[pano] ${url} did not load`));
    const abort = () => release(signal.reason);
    const ready = () => {
      cleanup();
      resolve(panoHandle(video));
    };
    const cleanup = () => {
      video.removeEventListener('loadeddata', ready);
      video.removeEventListener('error', fail);
      signal.removeEventListener('abort', abort);
    };
    video.addEventListener('loadeddata', ready);
    video.addEventListener('error', fail);
    signal.addEventListener('abort', abort, { once: true });
    video.load();
  });
}

/**
 * A 360 photo: downloaded with real progress (when the server sends its
 * length), decoded by the browser, and drawn no wider than `maxWidth` (the
 * GPU's texture limit, lower on weak devices), so a 12K photo still opens on
 * a phone. The original file is never changed.
 */
export async function loadPanoImage(
  url: string, onProgress: (p: number) => void, maxWidth: number, signal: AbortSignal, onDecode: () => void
): Promise<MeshModel> {
  const res = await fetch(url, { credentials: 'include', signal });
  if (!res.ok || !res.body) throw new Error(`[pano] ${url} answered ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let got = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      got += value.length;
      if (total) onProgress(Math.min(1, got / total));
    }
  } finally { reader.releaseLock(); }
  signal.throwIfAborted();
  onDecode();
  const src = URL.createObjectURL(new Blob(parts as BlobPart[], { type: res.headers.get('content-type') || 'image/jpeg' }));
  const img = new Image();
  img.src = src;
  const abort = () => img.removeAttribute('src');
  signal.addEventListener('abort', abort, { once: true });
  try {
    await img.decode();
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener('abort', abort);
    URL.revokeObjectURL(src);
  }
  let source: HTMLImageElement | HTMLCanvasElement = img;
  if (img.naturalWidth > maxWidth) {
    // ponytail: decoded at full size first; a 16K photo needs ~0.5 GB while it is resized.
    const c = document.createElement('canvas');
    c.width = maxWidth;
    c.height = Math.round((maxWidth * img.naturalHeight) / img.naturalWidth);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    img.removeAttribute('src');
    source = c;
  }
  onProgress(1);
  const texture = new THREE.Texture(source);
  texture.generateMipmaps = false; // seen close to 1:1; mipmaps would add a third more GPU memory
  texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return skyHandle(texture, 'pano-image', () => {
    img.removeAttribute('src');
    if (source instanceof HTMLCanvasElement) source.width = source.height = 0;
  });
}

function panoHandle(video: HTMLVideoElement): MeshModel {
  const play = () => { video.play().catch(() => { /* waits for a tap */ }); };
  const onTap = () => { if (video.paused) play(); };
  window.addEventListener('pointerdown', onTap);
  const onVisibility = () => { if (document.hidden) video.pause(); else play(); };
  document.addEventListener('visibilitychange', onVisibility);
  play();
  return skyHandle(new THREE.VideoTexture(video), 'pano-video', () => {
    window.removeEventListener('pointerdown', onTap);
    document.removeEventListener('visibilitychange', onVisibility);
    video.pause();
    video.removeAttribute('src');
    video.load();
  });
}

/** The picture on the inside of a sphere centred on the camera, as a space handle. */
function skyHandle(texture: THREE.Texture, name: string, release: () => void): MeshModel {
  texture.colorSpace = THREE.SRGBColorSpace;
  const geometry = new THREE.SphereGeometry(RADIUS, 96, 48);
  geometry.scale(-1, 1, 1); // seen from inside
  // A 360 camera puts straight ahead at the middle of the frame; three's
  // sphere puts that point 90° to the side. Face it the way a space opens (−Z).
  geometry.rotateY(-Math.PI / 2);
  const material = new THREE.MeshBasicMaterial({ map: texture, depthWrite: false, toneMapped: false });
  const sky = new THREE.Mesh(geometry, material);
  sky.name = name;
  sky.renderOrder = -1;
  sky.frustumCulled = false;

  const root = new THREE.Group();
  root.name = 'pano-model';
  root.add(sky);
  // Centred on whoever is looking: keep the space's turn (root), take the
  // camera's place. After three's own matrix update, before the draw.
  sky.onBeforeRender = (_r, _s, camera) => {
    sky.matrixWorld.copy(root.matrixWorld).setPosition(camera.matrixWorld.elements[12], camera.matrixWorld.elements[13], camera.matrixWorld.elements[14]);
  };

  // A small box round the centre: bounds drive the far plane and scale
  // guesses, and a 360 space is metric by definition.
  const half = 4;
  const wb = new THREE.Box3();
  return {
    root,
    getBounds() {
      wb.set(new THREE.Vector3(-half, -half, -half), new THREE.Vector3(half, half, half)).applyMatrix4(root.matrixWorld);
      return { min: { x: wb.min.x, y: wb.min.y, z: wb.min.z }, max: { x: wb.max.x, y: wb.max.y, z: wb.max.z } };
    },
    intersectsCapsule: () => ({ hit: false }),
    hasCollision: () => false,
    dispose() {
      release();
      texture.dispose();
      geometry.dispose();
      material.dispose();
      root.removeFromParent();
    }
  };
}
