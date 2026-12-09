import { IMG } from '../../data/images';
import type { BlogPost } from './types';

// Ideas, 2026-12-09. Industry facts checked the same day: the 2023 Inria paper; Niantic's SPZ format (open,
// MIT, late 2024); Meta's Hyperscape Capture beta (Quest 3/3S, September 2025); Khronos's KHR_gaussian_splatting
// glTF extension (experimental August 2025, release candidate 3 February 2026). No figures of our own.
export const gaussianSplatting2026: BlogPost = {
  slug: 'gaussian-splatting-in-2026-what-changed-for-3d-tours',
  title: 'Gaussian splatting in 2026: what changed for 3D tours and digital twins',
  metaTitle: 'Gaussian splatting in 2026: what changed',
  summary:
    'Three years after the paper, splats stream on phones, have an open file format and are joining glTF. What that means for virtual tours, heritage records and digital twins.',
  category: 'ideas',
  author: 'prabhat-bhusal',
  published: '2026-12-09',
  heroImage: { src: IMG['how-we-work/gaussian-splatting'], alt: 'A photorealistic Gaussian splat scene of a heritage site' },
  featured: true,
  relatedServices: [
    { label: '3D Virtual Tours', path: '/services/immersive-experiences/3d-virtual-tours/' },
    { label: 'Digital Twins & Survey', path: '/services/digital-twins/' },
  ],
  relatedWork: [{ label: 'Chilancho Stupa', path: '/work/chilancho-stupa-digital-heritage/' }],
  draft: false,
  body: [
    {
      type: 'p',
      text: 'In 2023 a research team at Inria published a way to draw photorealistic 3D scenes in real time: instead of building a place from flat surfaces, it is described as millions of small, soft, coloured blobs called Gaussians, and those blobs are "splatted" onto the screen fast enough to move through them. Three years on, the method has left the lab. Here is what changed, and what it means if you are planning a virtual tour, a heritage record or a digital twin.',
    },
    { type: 'h2', text: 'Splats now stream, so phones can open them' },
    {
      type: 'p',
      text: 'Early splat scenes were one heavy file that had to arrive in full before anything appeared. Capture systems now export scenes in levels of detail that stream in as you move, the way a map loads tiles. The scanner we use, a handheld XGRIDS Lixel, exports exactly this kind of scene, and our tours load the nearby detail first. The practical effect: a visitor on a phone sees the room within seconds and the fine detail fills in while they look around, instead of waiting for the whole building.',
    },
    { type: 'h2', text: 'An open file format, and a place in glTF' },
    {
      type: 'p',
      text: 'For a while every tool had its own splat file. Two things are fixing that. Niantic open-sourced SPZ, a compressed splat format often described as a JPEG for splats, at roughly a tenth of the size of the raw files. And the Khronos Group, which looks after the glTF standard for 3D on the web, added splats to glTF: experimental extensions in August 2025, then a release candidate of KHR_gaussian_splatting in February 2026, with companies such as XGRIDS, Niantic Spatial, NVIDIA, Esri, Autodesk and Cesium involved.',
    },
    {
      type: 'p',
      text: 'Why it matters to a client: a capture made today is less likely to be locked inside one viewer. As the standard settles, the same splat scene can travel between web viewers, game engines, GIS platforms and 3D Tiles, the format used for city-scale models.',
    },
    { type: 'h2', text: 'Headsets and phones can capture too' },
    {
      type: 'p',
      text: 'In September 2025 Meta began rolling out Hyperscape Capture, which lets Quest 3 owners scan a room with the headset and revisit it in VR as a splat scene a few hours later, after cloud processing. Phone apps such as Scaniverse do something similar. These are good for personal spaces. For a hotel, a campus or a monument, a survey-grade handheld laser scanner still matters: it measures the geometry, so the scene is the right size, walls stay straight and you can measure from it, and it captures a whole building in one walk.',
    },
    { type: 'h2', text: 'What has not changed' },
    {
      type: 'list',
      items: [
        'A splat is only as good as the capture. Views far from where the scanner went can look blurry or show floating artefacts, so planning the route still matters.',
        'Splats are built for looks. For reliable measurements they need laser scanning or survey control underneath, which is how we work.',
        'Glass, mirrors, moving people and very dark corners remain hard. We capture early, between guests or out of hours for that reason.',
        'Editing a splat scene is not like editing a 3D model. Moving a wall means capturing it again.',
      ],
    },
    { type: 'h2', text: 'What this means for your project' },
    {
      type: 'p',
      text: 'For hotels and campuses, a splat tour is now light enough to embed on your own website and open from a QR code on a brochure. For heritage sites, the same capture is both a record conservators can measure and an experience the public can walk. For developers and municipalities, the move into glTF and 3D Tiles means a site captured once can sit inside the planning tools you already use.',
    },
    { type: 'splat', demo: 'chilancho', caption: 'Chilancho Stupa, Kirtipur: one capture, shown here as a splat scene you can turn and explore.' },
    {
      type: 'p',
      text: 'If you are weighing a 360° photo tour against a full 3D one, or wondering whether your place suits splats at all, tell us about it. We will say honestly which format fits, and why.',
    },
  ],
};
