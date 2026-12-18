import { IMG } from '../../data/images';
import type { CaseStudyContent } from './types';

// Register W04.
export const basera: CaseStudyContent = {
  slug: 'basera-boutique-hotel-3d-experience',
  status: 'in-progress',
  name: 'Basera Boutique Hotel',
  titleTag: 'Basera Boutique Hotel Interactive 3D Experience | RCAAS',
  metaDescription:
    'How RCAAS built a photorealistic 3D experience of Basera Boutique Hotel so guests can explore its spaces and atmosphere before they book.',
  h1: 'Basera Boutique Hotel: arrive before you arrive',
  heroResult: 'Guests can look around the hotel before they book.',
  industryLabel: 'Hospitality & Tourism',
  image: IMG['case-basera-boutique-hotel/basera-boutique-hotel'],
  imageAlt: '3D view of Basera Boutique Hotel',
  placeType: 'Hotel',
  placeName: 'Basera Boutique Hotel',
  snapshot: [
    { label: 'Client', value: 'Basera Boutique Hotel' },
    { label: 'Goal', value: "Let guests feel the hotel's atmosphere before they book" },
    { label: 'Audience', value: 'Prospective guests, travel planners' },
    { label: 'Experience delivered', value: 'Photorealistic, explorable 3D experience on the RCAAS platform' },
    { label: 'Channels', value: 'Hotel website, booking enquiries and social media, from one link' },
    { label: 'Spaces captured', value: 'Lobby lounge, rooftop pool and banquet hall' },
    { label: 'Location', value: 'Babar Mahal, Kathmandu' },
    { label: 'Date', value: 'November 2026' },
    { label: 'Methods', value: 'Handheld SLAM laser scanning, Gaussian splatting' },
  ],
  // the live tour on RCAAS Studio (project "baseras"; banquet hall published 2026-11-24)
  embedUrl: 'https://tours.rcaas.tech/baseras',
  location: 'Babar Mahal, Kathmandu',
  date: '2026-11',
  embedDemo: 'basera',
  embedCaption: 'Look around Basera as a guest would.',
  challenge:
    'A boutique hotel sells atmosphere. Photos show only what the photographer chose to show, and guests still wonder what the spaces really feel like.',
  story:
    'We framed the experience as an arrival: entering the hotel and moving through the spaces a guest would discover on their first evening: through the doors into the lobby lounge, up to the rooftop pool with its view across the city, and into the banquet hall where events are planned.',
  built:
    "We captured the hotel's spaces and published them as a photorealistic, explorable 3D experience on our platform. Each space was walked once with a handheld laser scanner, so the lobby, the rooftop pool and the banquet hall each became a space guests can move through freely, with the hall's capacity and booking details pinned where they are seen.",
  received: "A shareable 3D experience for the hotel's website and marketing, with an embed code for its own site, a QR code for print, and booking and enquiry buttons inside the tour that reach the hotel's team.",
  results:
    'The lobby, the rooftop pool and the banquet hall are live as one tour on a single link, with the hall’s capacity and booking details inside it, ready for the hotel’s website, replies to booking enquiries and social posts.',
  resultsPending: 'Visits, time spent and enquiries since launch (from the platform report).',
  clientVoicePending: 'A quote from the hotel, with written permission.',
  // Views rendered from Basera's own 3D capture (2026-12-09): stand-ins until the owner adds photos.
  gallery: [
    { src: '/assets/images/case-basera-boutique-hotel/gallery-lobby-lounge.webp', alt: 'Lobby lounge at Basera Boutique Hotel with red armchairs and lotus wall art', caption: 'The lobby lounge, as guests see it in the 3D tour.' },
    { src: '/assets/images/case-basera-boutique-hotel/gallery-lobby-entrance.webp', alt: 'Entrance and lounge of Basera Boutique Hotel seen from inside', caption: 'Arriving: the entrance and the lounge beyond it.' },
    { src: '/assets/images/case-basera-boutique-hotel/gallery-rooftop-pool.webp', alt: 'Rooftop pool at Basera Boutique Hotel with the city behind it', caption: 'The rooftop pool, captured with the view across Kathmandu.' },
    { src: '/assets/images/case-basera-boutique-hotel/gallery-banquet-hall.webp', alt: 'Banquet hall at Basera Boutique Hotel set for a meeting', caption: 'The banquet hall, set for a meeting.' },
  ],
  used: [
    { label: '3D virtual tours', path: '/services/immersive-experiences/3d-virtual-tours/' },
    { label: 'Our platform', path: '/platform/' },
  ],
  industry: { label: 'Hospitality & Tourism', path: '/industries/hospitality-tourism/' },
  nextSlug: 'chilancho-stupa-digital-heritage',
};
