import { IMG } from '../../data/images';
import type { CaseStudyContent } from './types';

// Register W01.
export const chilanchoStupa: CaseStudyContent = {
  slug: 'chilancho-stupa-digital-heritage',
  status: 'completed',
  name: 'Chilancho Stupa',
  titleTag: 'Chilancho Stupa 3D Heritage Documentation | RCAAS',
  metaDescription:
    'How RCAAS documented Chilancho Stupa in 3D to preserve its form, proportions and detail, and created a model anyone can explore.',
  h1: 'Chilancho Stupa: a lasting 3D record of a cultural monument',
  heroResult: 'A historic stupa recorded in measurable 3D, ready to be studied and shared.',
  industryLabel: 'Heritage & Culture',
  image: IMG['case-chilancho-stupa/chilancho-stupa'],
  imageAlt: '3D view of Chilancho Stupa',
  placeType: 'LandmarksOrHistoricalBuildings',
  placeName: 'Chilancho Stupa',
  snapshot: [
    { label: 'Client', value: 'In-house research by RCAAS Technology' },
    { label: 'Goal', value: "Preserve the stupa's form, proportions and detail in an accurate, lasting record" },
    { label: 'Audience', value: 'The public' },
    { label: 'Experience delivered', value: 'Web-based 3D visualisation and VR development' },
    { label: 'Channels', value: 'Website' },
    { label: 'Captured', value: 'The main stupa, its courtyard shrines and the terraces around it' },
    { label: 'Location', value: 'Kirtipur, Kathmandu Valley' },
    { label: 'Date', value: 'October 2025' },
    { label: 'Methods', value: 'Handheld SLAM laser scanning, Gaussian splatting' },
  ],
  // the existing XGRIDS viewer (owner-confirmed demo, 2026-11-03); never labelled as hosted on RCAAS Studio
  embedUrl: 'https://lcc-viewer.xgrids.com/pub/dbdxnc-chalincho_hd',
  location: 'Kirtipur, Kathmandu Valley',
  date: '2025-10',
  embedDemo: 'chilancho',
  embedCaption: 'Explore Chilancho Stupa from every angle.',
  challenge:
    "Chilancho Stupa is a historic Buddhist chaitya complex in Kirtipur, known for its group of stupas and traditional brick-and-stone architecture, and it deserves a lasting, accurate record. We documented it as an in-house research project. Like many heritage structures in Nepal, it changes with weather, time and seismic risk, and photographs alone can't capture its full form.",
  story:
    'We set out to record the stupa as it stands today, so that it can be measured and studied by conservators, and explored by anyone, long after this moment. The record became a 3D experience anyone can explore in a web browser, and the starting point for our VR development.',
  built:
    'We captured the stupa and its surroundings, then processed the data into an accurate 3D record and a photorealistic model. We walked the courtyard and the terraces around the main stupa with a handheld laser scanner, timing the work around worshippers, and processed the capture into a Gaussian splat scene that keeps the brick, stone and gilded detail as it looks in daylight.',
  received: 'An in-house project, so there was no client handover: the result is a web-based 3D experience of the stupa, shown on our website.',
  results:
    'Anyone can now explore the stupa in a web browser, from any angle, as it stood in October 2025. The same capture is the starting point of our VR development and a reference for anyone studying the site.',
  resultsPending: 'How the record has been used: research, conservation planning, public views.',
  clientVoicePending: 'An in-house project: no client quote.',
  // Freely licensed photos of the site (Wikimedia Commons, CC BY-SA 4.0), credited under each one.
  gallery: [
    { src: '/assets/images/case-chilancho-stupa/gallery-courtyard-evening.webp', alt: 'Chilancho Stupa and its courtyard shrines in evening light, Kirtipur', caption: 'The main stupa and its courtyard in evening light.', credit: { name: 'Sunil kawan', license: 'CC BY-SA 4.0', url: 'https://commons.wikimedia.org/wiki/File:Chilancho_Vihar.jpg' } },
    { src: '/assets/images/case-chilancho-stupa/gallery-south-face.webp', alt: 'South face of Chilancho Stupa with its terraced brick base', caption: 'The south face and the terraced base.', credit: { name: 'Nirmal Dulal', license: 'CC BY-SA 4.0', url: 'https://commons.wikimedia.org/wiki/File:Chilancho_(South_Face).jpg' } },
    { src: '/assets/images/case-chilancho-stupa/gallery-shrine-detail.webp', alt: 'Carved shrine and stone figures at the base of Chilancho Stupa', caption: 'Carved shrines and stone figures at the base: the detail a 3D record keeps.', credit: { name: 'Arnav shk', license: 'CC BY-SA 4.0', url: 'https://commons.wikimedia.org/wiki/File:Chilancho_Vihar_(Stupa).jpg' } },
    { src: '/assets/images/case-chilancho-stupa/gallery-approach-steps.webp', alt: 'Brick steps leading up to Chilancho Stupa between old houses in Kirtipur', caption: 'The steps up to the stupa from the old town.', credit: { name: 'Nabin K. Sapkota', license: 'CC BY-SA 4.0', url: 'https://commons.wikimedia.org/wiki/File:Chilancho,_Kirtipur_26.jpg' } },
  ],
  used: [
    { label: 'Digital Twins & Survey', path: '/services/digital-twins/' },
    { label: '3D Laser Scanning', path: '/services/digital-twins/3d-laser-scanning/' },
  ],
  industry: { label: 'Heritage & Culture', path: '/industries/heritage-culture/' },
  nextSlug: 'nepathya-school-college-3d-campus-tour',
};
