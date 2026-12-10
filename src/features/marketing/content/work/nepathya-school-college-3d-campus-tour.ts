import { IMG } from '../../data/images';
import type { CaseStudyContent } from './types';

// Register W02.
export const nepathya: CaseStudyContent = {
  slug: 'nepathya-school-college-3d-campus-tour',
  status: 'completed',
  name: 'Nepathya School and College',
  titleTag: 'Nepathya School & College 3D Campus Tour | RCAAS',
  metaDescription:
    'An interactive 3D campus tour that lets families explore Nepathya School and College from home before they visit or apply.',
  h1: 'Nepathya School and College: a campus families can explore from home',
  heroResult: 'A campus visit any family can take, from anywhere.',
  industryLabel: 'Education',
  image: IMG['case-nepathya-school-college/nepathya-school-and-college'],
  imageAlt: '3D view of the Nepathya School and College campus',
  placeType: 'EducationalOrganization',
  placeName: 'Nepathya School and College',
  snapshot: [
    { label: 'Client', value: 'Nepathya School and College' },
    { label: 'Goal', value: 'Let parents and students explore the campus before they visit or apply' },
    { label: 'Audience', value: 'Prospective students and their families' },
    { label: 'Experience delivered', value: 'Gamified, interactive 3D virtual tour of the campus' },
    { label: 'Channels', value: 'Web link' },
    { label: 'Programmes', value: 'Including BCA and BSc CSIT, affiliated with Tribhuvan University' },
    { label: 'Spaces captured', value: 'Gate and grounds, classrooms, computer labs and the library' },
    { label: 'Location', value: 'Tilottama, Rupandehi' },
    { label: 'Date', value: 'August 2026' },
    { label: 'Methods', value: 'Handheld SLAM laser scanning, Gaussian splatting' },
  ],
  embedUrl: null,
  location: 'Tilottama, Rupandehi',
  date: '2026-08',
  embedDemo: 'nepathya',
  embedCaption: 'Walk the campus as a visiting family would.',
  challenge:
    'Parents and students choose an institution by how it feels, but not everyone can visit before deciding. Photos in a prospectus look much the same from one school to the next.',
  story:
    "We designed the tour as a family's first visit: arriving at the entrance, then moving through the spaces that matter most when choosing a school. From the gate and the grounds into the classrooms, then the labs and the library, so a family sees the campus in the order they would walk it.",
  built:
    'We captured the campus and built a photorealistic 3D tour that visitors walk through in a browser. The capture was planned around the school day, so classrooms and labs were scanned empty and the grounds when they were quiet.',
  received: 'A shareable 3D virtual tour of the campus for admissions and promotion: one link for the website, social media and messages to parents, and a QR code for printed material.',
  results:
    'Families who can’t travel to Tilottama can walk the campus from home, and the admissions team shares the tour as one link with every enquiry.',
  resultsPending: 'Tour visits, time spent and admissions enquiries since launch.',
  clientVoicePending: 'A quote from the college, with written permission.',
  // Views from our own 3D capture of the campus (2026-12-10).
  gallery: [
    { src: '/assets/images/case-nepathya-school-college/gallery-block-entrance.webp', alt: 'An entrance to one of the brick blocks at Nepathya School and College', caption: 'An entrance to one of the brick campus blocks, from our 3D capture.' },
    { src: '/assets/images/case-nepathya-school-college/gallery-paved-walk.webp', alt: 'Paved walk between campus blocks at Nepathya School and College, with the playground beyond', caption: 'The paved walk between the blocks, with the playground beyond.' },
    { src: '/assets/images/case-nepathya-school-college/gallery-glass-hall.webp', alt: 'Glass-walled hall with a ramp at its door at Nepathya School and College', caption: 'A glass-walled hall with a ramp at its door.' },
    { src: '/assets/images/case-nepathya-school-college/gallery-block-steps.webp', alt: 'Steps up to the doors of a campus block at Nepathya School and College', caption: 'Steps up to the doors of a campus block.' },
  ],
  used: [{ label: '3D virtual tours', path: '/services/immersive-experiences/3d-virtual-tours/' }],
  industry: { label: 'Education', path: '/industries/education/' },
  nextSlug: 'madan-ashrit-polytechnic-3d-campus-tour',
};
