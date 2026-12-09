import { IMG } from '../../data/images';
import type { BlogPost } from './types';

// Behind the capture. Facts from the case study (in-house research, Kirtipur, October 2025, handheld SLAM
// scanning, Gaussian splatting); written 2026-12-09. The photo in the body is Commons CC BY-SA 4.0, credited.
export const behindTheCaptureChilancho: BlogPost = {
  slug: 'behind-the-capture-chilancho-stupa',
  title: 'Behind the capture: documenting Chilancho Stupa in 3D',
  metaTitle: 'Behind the capture: Chilancho Stupa',
  summary:
    'A day on site at a heritage monument in Kirtipur: planning, permissions, ground and aerial capture, respect for the site, and what the 3D record makes possible.',
  category: 'behind-the-capture',
  author: null,
  published: '2026-11-25',
  heroImage: { src: IMG['heritage-motion-backdrop/3d-model-of-chilancho-stupa'], alt: '3D model of Chilancho Stupa made from our capture' },
  relatedWork: [{ label: 'Chilancho Stupa case study', path: '/work/chilancho-stupa-digital-heritage/' }],
  relatedIndustries: [{ label: 'Heritage and culture', path: '/industries/heritage-culture/' }],
  aboutPlace: 'Chilancho Stupa, Kirtipur',
  draft: false,
  body: [
    { type: 'h2', text: 'Why this stupa' },
    {
      type: 'p',
      text: 'Chilancho is a historic Buddhist chaitya complex on the hill of Kirtipur: a main stupa surrounded by smaller ones and by shrines of brick, stone and gilded metal. It is a living place of worship, not a museum. Like much of the Kathmandu Valley’s heritage it lives with weather, time and earthquakes, and a photograph records only one view of it. We wanted a record that keeps its whole form, at its real size, and that anyone can explore.',
    },
    { type: 'h2', text: 'Before we arrived: permissions and planning' },
    {
      type: 'p',
      text: 'A heritage capture starts with people, not equipment. We spoke with the people who look after the site, explained what a scanner does (it measures with light and touches nothing) and agreed when we could work. We walked the site first to plan a route that would see every face of the stupa and every shrine, and chose an early start, when the light is soft and the courtyard is quiet.',
    },
    { type: 'h2', text: 'On site' },
    {
      type: 'p',
      text: 'We captured Chilancho in October 2025 with a handheld SLAM laser scanner. SLAM means the scanner works out where it is while it moves, so there are no tripods to set up: we walked steady loops around the main stupa, along the terraces and through the gaps between shrines, while the scanner measured the geometry and its cameras recorded the colour. When worshippers came to pray, we paused and waited.',
    },
    {
      type: 'image',
      src: '/assets/images/case-chilancho-stupa/gallery-courtyard-evening.webp',
      alt: 'Chilancho Stupa and its courtyard shrines in evening light, Kirtipur',
      caption: 'Chilancho Stupa and its courtyard. Photo: Sunil kawan, CC BY-SA 4.0, via Wikimedia Commons.',
    },
    { type: 'h2', text: 'What was hard' },
    {
      type: 'list',
      items: [
        'Fine carving: the small shrines and stone figures need slow, close passes, or the detail turns soft.',
        'Gilded metal: shiny surfaces reflect the sky and change colour as you move, which confuses any capture.',
        'People: a sacred site has visitors at every hour. We work around them, never through them, and remove nobody.',
        'Light: midday sun gives hard shadows that end up baked into the model, so we kept to the soft hours.',
      ],
    },
    { type: 'h2', text: 'From capture to record' },
    {
      type: 'p',
      text: 'Back in the office the scan became two things. The first is a measured 3D record: the stupa’s proportions and the layout of the courtyard, which a conservator can measure from and compare with a future capture. The second is a Gaussian splat scene, which looks like the place in daylight and opens in a web browser, so a student abroad or a family in another district can walk round the stupa. The same record is the starting point for our VR work.',
    },
    { type: 'splat', demo: 'chilancho', caption: 'Turn and explore Chilancho Stupa as we captured it.' },
  ],
};
