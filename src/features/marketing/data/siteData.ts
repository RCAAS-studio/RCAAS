import { IMG } from './images';
import { REGISTER_REVIEW } from './registerReview';
import { Pillar, Industry, CaseStudy, ToolkitItem, PlaceholderItem } from '../types';

export const SITE_METADATA = {
  legalName: 'RCAAS Technology Pvt. Ltd.',
  displayName: 'RCAAS Technology',
  shortName: 'RCAAS',
  // confirmed tagline (owner decisions, 2026-11-03)
  tagline: 'Turn real places into experiences that move people.',
  nameMeaning: 'Reality Capture as a Service',
  location: 'Kathmandu, Nepal',
  // the office moved to Chakupat (owner, 2026-12-09)
  address: 'Chakupat, Lalitpur, Nepal',
  // G06: owner-confirmed decisions, 2026-11-03 (phone and WhatsApp +977 9810789487).
  // Every page reads the same NAP from here; with this false, the Contact and Thank-you pages and the
  // contactPoint schema show [[TBI]] placeholders instead.
  contactConfirmed: true,
  // owner-confirmed, 2026-11-03
  officeHours: 'Sunday–Friday, 10:00 AM–5:30 PM Nepal Time; Saturday closed' as string | null,
  // read as "We aim to reply within …": an aim, not a guarantee (owner-confirmed, 2026-11-03)
  responseTime: 'one working day' as string | null,
  mapsUrl: 'https://www.google.com/maps/search/?api=1&query=Chakupat%2C%20Lalitpur%2C%20Nepal' as string | null,
  phone: '+977 981 078 9487',
  whatsapp: '+977 981 078 9487',
  whatsappUrl: 'https://wa.me/9779810789487?text=Hello%20RCAAS%2C%20I%20would%20like%20to%20discuss%20a%203D%20reality%20capture%20project.',
  email: 'inquiry.rcaas@gmail.com',
  // G09: owner-confirmed, 2026-11-03
  foundingYear: '2026' as string | null,
  // the planned legal name; registration is pending, so it is never stated as registered nor put in schema legalName
  registrationPending: true,
  boilerplate:
    'RCAAS Technology is a Kathmandu-based reality capture and immersive experience company. Our engineers and game developers capture real places with advanced laser and aerial scanning, then turn them into 3D tours, VR, AR and visual stories that help organisations win customers, engage audiences and preserve what matters.',
};

export const PILLARS: Pillar[] = [
  {
    id: 'immersive-experiences',
    slug: 'immersive-experiences',
    title: 'Immersive Experiences',
    promise: 'Let people step inside.',
    body: 'Photorealistic 3D tours that open from a link, VR that puts visitors on site, and interactive experiences built with game-engine tools.',
    chips: ['3D virtual tours', 'VR', 'AR', 'Interactive experiences'],
    link: '/services/immersive-experiences/',
    iconName: 'View',
  },
  {
    id: 'visual-storytelling',
    slug: 'visual-storytelling',
    title: 'Visual Storytelling',
    promise: 'Turn your place into a story.',
    body: 'Guided tours, cinematic fly-through films and social content made from your 3D capture, shaped around what you want your audience to feel and do.',
    chips: ['Guided tours', 'Fly-through films', 'Social content', 'Exhibitions'],
    link: '/services/visual-storytelling/',
    iconName: 'Film',
  },
  {
    id: 'digital-twins',
    slug: 'digital-twins',
    title: 'Digital Twins & Survey',
    promise: 'Measure, design and plan from reality.',
    body: 'Accurate 3D records of buildings, sites and landscapes, captured with advanced laser and aerial scanning, ready for design, planning and preservation.',
    chips: ['3D laser scanning', 'Drone mapping', 'As-built data', 'Survey & GIS'],
    link: '/services/digital-twins/',
    iconName: 'Compass',
  },
  {
    id: 'game-worlds-assets',
    slug: 'game-worlds-assets',
    title: 'Game Worlds & Assets',
    promise: 'Real places. Ready to play.',
    body: 'Real locations, objects and heritage sites captured as Gaussian splats and turned into game-ready environments and props for Unreal, Unity and real-time experiences.',
    chips: ['Gaussian splat assets', 'Game environments', 'Unreal & Unity', 'Real-time scenes'],
    link: '/services/game-worlds-assets/',
    iconName: 'Gamepad2',
  },
];

export const INDUSTRIES: Industry[] = [
  {
    id: 'hospitality-tourism',
    slug: 'hospitality-tourism',
    title: 'Hospitality & Tourism',
    goalHeadline: 'Fill rooms and inspire visits.',
    whoItsFor: 'Hotels, resorts, destinations, tourism boards',
    summary: 'Let guests and travellers explore before they book or travel.',
    proof: 'Basera Boutique Hotel',
    link: '/industries/hospitality-tourism/',
    badge: 'Hospitality & Tourism',
  },
  {
    id: 'education',
    slug: 'education',
    title: 'Education',
    goalHeadline: 'Let students walk your campus before they apply.',
    whoItsFor: 'Schools, colleges, universities, technical institutes',
    summary: 'Show classrooms, labs and grounds to families near and far.',
    proof: 'Nepathya School and College · Madan Ashrit Memorial Polytechnic Institute',
    link: '/industries/education/',
    badge: 'Education',
  },
  {
    id: 'real-estate-architecture',
    slug: 'real-estate-architecture',
    title: 'Real Estate & Architecture',
    goalHeadline: 'Sell, design and renovate from reality.',
    whoItsFor: 'Developers, agents, architects, interior designers',
    summary: 'Give buyers a true sense of space and designers accurate measurements.',
    link: '/industries/real-estate-architecture/',
    badge: 'Real Estate & Architecture',
  },

  {
    id: 'heritage-culture',
    slug: 'heritage-culture',
    title: 'Heritage & Culture',
    goalHeadline: 'Preserve heritage and share it with the world.',
    whoItsFor: 'Conservators, researchers, museums, heritage trusts',
    summary: 'Create a lasting record people everywhere can explore.',
    proof: 'Chilancho Stupa (Kirtipur)',
    link: '/industries/heritage-culture/',
    badge: 'Heritage & Culture',
  },
  {
    id: 'government-municipalities',
    slug: 'government-municipalities',
    title: 'Government & Municipalities',
    goalHeadline: 'Plan better and bring citizens along.',
    whoItsFor: 'Municipalities, planning authorities, infrastructure agencies',
    summary: 'Reliable 3D data for planning, and public experiences people understand.',
    link: '/industries/government-municipalities/',
    badge: 'Government & Municipalities',
  },


  {
    id: 'filmmaking',
    slug: 'filmmaking',
    title: 'Filmmaking',
    goalHeadline: 'Take your camera anywhere in a real place.',
    whoItsFor: 'Filmmakers, production companies and content creators',
    summary: 'Cinematic fly-through films, guided tours and real-time scenes made from real locations.',
    link: '/industries/filmmaking/',
    badge: 'Filmmaking',
  },
  {
    id: 'nonprofit-international-development',
    slug: 'nonprofit-international-development',
    title: 'Nonprofit & International Development',
    goalHeadline: 'Show the place. Share the impact.',
    whoItsFor: 'Nonprofits, NGOs, development agencies, donor-funded programmes',
    summary: 'Project sites funders and partners can explore from a link, with measured records before and after.',
    link: '/industries/nonprofit-international-development/',
    badge: 'Nonprofit & Development',
  },
  {
    id: 'banking-financial-institutions',
    slug: 'banking-financial-institutions',
    title: 'Banks & Financial Institutions',
    goalHeadline: 'See the progress. Check it against the paper.',
    whoItsFor: 'Banks, financial institutions, lenders and credit teams',
    summary: 'Dated 3D captures of a financed site, set beside the documented progress.',
    link: '/industries/banking-financial-institutions/',
    badge: 'Banking',
  },
];

export const CASE_STUDIES: CaseStudy[] = [
  {
    id: 'chilancho-stupa',
    slug: 'chilancho-stupa-digital-heritage',
    title: 'Chilancho Stupa',
    tag: 'Heritage',
    line: 'Documented in 3D to preserve its form and detail for study and for the public.',
    location: 'Kirtipur, Kathmandu Valley',
    clientGoal: "Preserve a cultural monument's form, proportions and detail.",
    whatWeCreated: 'A measured 3D record and a photorealistic model.',
    posterAlt: '3D view of Chilancho Stupa',
    heroImage: IMG['case-cards/chilancho-stupa'],
    embedDemoId: 'chilancho',
  },
  {
    id: 'nepathya-college',
    slug: 'nepathya-school-college-3d-campus-tour',
    title: 'Nepathya School and College',
    tag: 'Education',
    line: 'A campus tour families can take from home.',
    location: 'Tilottama, Rupandehi',
    clientGoal: 'Let families explore the campus before they visit.',
    whatWeCreated: 'An interactive 3D campus tour.',
    posterAlt: '3D view of Nepathya School and College campus',
    heroImage: IMG['case-cards/nepathya-school-and-college'],
    embedDemoId: 'nepathya',
  },
  {
    id: 'madan-ashrit',
    slug: 'madan-ashrit-polytechnic-3d-campus-tour',
    title: 'Madan Ashrit Memorial Polytechnic Institute',
    tag: 'Education',
    line: 'Workshops and labs prospective students can explore for themselves.',
    location: 'Kadaghari, Kathmandu',
    clientGoal: "Show workshops and labs that photos can't convey.",
    whatWeCreated: "An interactive 3D tour of the institute's facilities.",
    posterAlt: '3D view of workshops at Madan Ashrit Memorial Polytechnic Institute',
    heroImage: IMG['case-cards/madan-ashrit-polytechnic-institute'],
    embedDemoId: 'madan',
  },
  {
    id: 'basera-hotel',
    slug: 'basera-boutique-hotel-3d-experience',
    title: 'Basera Boutique Hotel',
    tag: 'Hospitality',
    line: 'A hotel guests can look around before they book.',
    location: 'Babar Mahal, Kathmandu',
    clientGoal: "Let guests feel the hotel's atmosphere before they book.",
    whatWeCreated: 'A photorealistic, explorable 3D experience on our platform.',
    posterAlt: '3D view of Basera Boutique Hotel',
    heroImage: IMG['case-cards/basera-boutique-hotel'],
    embedDemoId: 'basera',
  },
];

export const TOOLKIT: ToolkitItem[] = [
  {
    category: 'Handheld laser scanning',
    whatItDoesForYou: 'Captures interiors and complex structures quickly and accurately without touching anything.',
    examples: ['XGRIDS Lixel Kitty K1 (handheld SLAM LiDAR)'],
  },
  {
    category: 'Aerial capture',
    whatItDoesForYou: 'Captures roofs, courtyards, landscapes and whole sites from above, subject to flight approvals.',
    examples: ['DJI Mavic 3E survey drone'],
  },
  {
    category: 'Survey positioning',
    whatItDoesForYou: 'Places everything in real-world geographic coordinates for engineering and municipal GIS.',
    examples: ['Survey-grade GNSS, set out in each project proposal'],
  },
  {
    category: '3D reconstruction',
    whatItDoesForYou: 'Turns captures into photorealistic 3D (Gaussian splatting) and high-density point clouds.',
    examples: ['LCC Studio, CyberColor'],
  },
  {
    category: 'Real-time & game engines',
    whatItDoesForYou: 'Crafts interactive, gamified, and VR walkthrough experiences that feel natural and fluid.',
    examples: ['Unreal Engine 5, Unity'],
  },
  {
    category: 'Film & content production',
    whatItDoesForYou: 'Generates cinematic fly-throughs, lighting passes, and social cuts directly from 3D scans.',
    examples: ['Virtual camera paths, colour grading and rendering, with tools chosen per project'],
  },
  {
    category: 'Delivery',
    whatItDoesForYou: 'A web viewer on phones and laptops with nothing to install; VR experiences built separately for headsets.',
    examples: ['RCAAS Studio, Meta Quest 2, 3 and 3S (tested)'],
  },
];

const REGISTER_ITEMS: PlaceholderItem[] = [
  { id: 'G01', item: 'Short display form "RCAAS" confirmed; logo wordmark', usedOn: 'Global', priority: 'B', status: 'Simulated in Production' },
  { id: 'G02', item: 'Name meaning: "Reality Capture as a Service"', usedOn: 'Home, About, schema', priority: 'H', status: 'Simulated in Production' },
  { id: 'G03', item: 'Tagline: "Turn real places into experiences that move people." (owner-confirmed 2026-11-03)', usedOn: 'Home H1, schema slogan', priority: 'B', status: 'Simulated in Production' },
  { id: 'G04', item: 'Domain: rcaas.tech (production apex)', usedOn: 'Config', priority: 'B', status: 'Simulated in Production' },
  { id: 'G05', item: 'Logo, favicon, brand styling (Loro Labs aesthetic)', usedOn: 'Global', priority: 'B', status: 'Simulated in Production' },
  { id: 'G06', item: 'Contact NAP, phone, WhatsApp +977 981 078 9487 (owner-confirmed 2026-11-03), address Chakupat, Lalitpur (moved 2026-12-09)', usedOn: 'Footer, Contact, schema', priority: 'B', status: 'Simulated in Production' },
  { id: 'G07', item: 'Social URLs (LinkedIn, YouTube, X)', usedOn: 'Footer, sameAs', priority: 'H', status: 'Simulated in Production' },
  { id: 'G08', item: 'Google Business Profile + local categories', usedOn: 'Local SEO', priority: 'H', status: 'Simulated in Production' },
  { id: 'G09', item: 'Founding year: 2026; registration pending', usedOn: 'About, schema', priority: 'H', status: 'Simulated in Production' },
  { id: 'G10', item: 'Company story & engineering heritage', usedOn: 'About', priority: 'B', status: 'Simulated in Production' },
  { id: 'G11', item: 'Hosting, form handler, analytics, video host', usedOn: 'Build', priority: 'B', status: 'Simulated in Production' },
  { id: 'G12', item: 'Nepali language option flag (en-GB default)', usedOn: 'i18n', priority: 'N', status: 'Simulated in Production' },
  { id: 'G13', item: 'AI training crawlers allow/block in robots.txt', usedOn: 'robots.txt', priority: 'H', status: 'Simulated in Production' },
  { id: 'G14', item: 'Response time: aim to reply within one working day (not a guarantee)', usedOn: 'Contact', priority: 'H', status: 'Simulated in Production' },
  { id: 'G15', item: 'International work coverage', usedOn: 'FAQ, areaServed', priority: 'H', status: 'Simulated in Production' },
  { id: 'G16', item: 'Hero image/video & OG images', usedOn: 'Global', priority: 'B', status: 'Simulated in Production' },
  { id: 'E01', item: 'Team disciplines (engineers + game developers)', usedOn: 'About, boilerplate', priority: 'H', status: 'Simulated in Production' },
  { id: 'E02', item: 'Game engines used: Unreal Engine 5 & Unity', usedOn: 'Immersive pillar, Toolkit', priority: 'B', status: 'Simulated in Production' },
  { id: 'E03', item: 'Interactive walkthroughs & gamified paths', usedOn: 'Immersive pillar', priority: 'B', status: 'Simulated in Production' },
  { id: 'E04', item: 'AR: assessed per project only, no blanket claim', usedOn: 'Immersive pillar, Toolkit', priority: 'B', status: 'Simulated in Production' },
  { id: 'E05', item: 'VR: tested on Meta Quest 2, 3 and 3S; no platform VR mode yet', usedOn: 'Immersive pillar, FAQ', priority: 'H', status: 'Simulated in Production' },
  { id: 'E06', item: 'Storytelling outputs: guided voiceover & fly-throughs', usedOn: 'Storytelling pillar', priority: 'B', status: 'Simulated in Production' },
  { id: 'S01', item: 'Turnaround: set per project; no time commitments published', usedOn: 'KeyFacts, FAQ', priority: 'H', status: 'Simulated in Production' },
  { id: 'S02', item: 'Pricing basis: clear custom quote per area/space', usedOn: 'Services hub, Learn', priority: 'H', status: 'Simulated in Production' },
  { id: 'S03', item: 'Accuracy: agreed per project; no accuracy figures published', usedOn: 'Digital twins, How we work', priority: 'B', status: 'Simulated in Production' },
  { id: 'S04', item: 'File formats: LAS, E57, OBJ, FBX, IFC, CAD DXF', usedOn: 'Digital twins', priority: 'H', status: 'Simulated in Production' },
  { id: 'P01', item: 'Platform embed format: zero-download iframe/modal', usedOn: 'Platform, SplatEmbed', priority: 'B', status: 'Simulated in Production' },
  { id: 'P02', item: 'Platform features: custom branding, hotspots, CTAs, analytics', usedOn: 'Platform', priority: 'B', status: 'Simulated in Production' },
  { id: 'P03', item: 'Live demo models: Chilancho Stupa, Basera Hotel', usedOn: 'Home, Platform, Work', priority: 'B', status: 'Simulated in Production' },
  { id: 'P05', item: 'Hosting: term per project; 14-day grace, then 30 days retained; reminders planned', usedOn: 'Platform, FAQ', priority: 'B', status: 'Simulated in Production' },
  { id: 'P06', item: 'Measured mobile first-load payload and time', usedOn: 'Viewer, performance claims', priority: 'N', status: 'Needs verification' },
  { id: 'H01', item: 'Heritage archive/handover protocols', usedOn: 'Heritage, Digital twins', priority: 'H', status: 'Simulated in Production' },
  { id: 'H02', item: 'Data: tour clients get hosted access only; survey/heritage handover per contract', usedOn: 'How we work, Terms', priority: 'B', status: 'Simulated in Production' },
  { id: 'W01', item: 'Chilancho Stupa verified case details', usedOn: 'Work', priority: 'B', status: 'Simulated in Production' },
  { id: 'W02', item: 'Nepathya School & College verified case details', usedOn: 'Work', priority: 'B', status: 'Simulated in Production' },
  { id: 'W03', item: 'Madan Ashrit Memorial Polytechnic Institute verified case details', usedOn: 'Work', priority: 'B', status: 'Simulated in Production' },
  { id: 'W04', item: 'Basera Boutique Hotel verified case details', usedOn: 'Work', priority: 'B', status: 'Simulated in Production' },
  { id: 'T01', item: 'Core engineering leadership & game developer profiles', usedOn: 'About', priority: 'B', status: 'Simulated in Production' },
  { id: 'S05', item: 'Capture equipment and GNSS specifications', usedOn: 'About, Digital twins', priority: 'H', status: 'To Be Input' },
  { id: 'L01', item: 'Guide author, date and supporting project observations', usedOn: 'Learn', priority: 'H', status: 'To Be Input' },
  { id: 'LEGAL01', item: 'Privacy, terms, consent and retention decisions', usedOn: 'Privacy, Terms', priority: 'B', status: 'To Be Confirmed' },
];

export const PLACEHOLDER_REGISTER: PlaceholderItem[] = REGISTER_ITEMS.map(item => {
  const review = REGISTER_REVIEW[item.id];
  return { ...item, ...review, status: review?.status ?? 'To Be Confirmed' };
});
