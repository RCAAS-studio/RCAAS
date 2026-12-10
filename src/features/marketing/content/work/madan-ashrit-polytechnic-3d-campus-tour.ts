import { IMG } from '../../data/images';
import type { CaseStudyContent } from './types';

// Register W03.
export const madanAshrit: CaseStudyContent = {
  slug: 'madan-ashrit-polytechnic-3d-campus-tour',
  status: 'completed',
  name: 'Madan Ashrit Memorial Polytechnic Institute',
  titleTag: 'Madan Ashrit Memorial Polytechnic 3D Campus Tour | RCAAS',
  metaDescription:
    'An interactive 3D tour that lets prospective students explore the workshops and labs of Madan Ashrit Memorial Polytechnic Institute before they enrol.',
  h1: 'Madan Ashrit Memorial Polytechnic Institute: hands-on learning, made visible',
  heroResult: 'Workshops and labs prospective students can explore for themselves.',
  industryLabel: 'Education',
  image: IMG['case-madan-ashrit-polytechnic/madan-ashrit-polytechnic-institute'],
  imageAlt: '3D view of Madan Ashrit Memorial Polytechnic Institute',
  placeType: 'CollegeOrUniversity',
  placeName: 'Madan Ashrit Memorial Polytechnic Institute',
  snapshot: [
    { label: 'Client', value: 'Madan Ashrit Memorial Polytechnic Institute' },
    { label: 'Goal', value: 'Show the practical facilities that set technical education apart' },
    { label: 'Audience', value: 'Prospective technical students and their families' },
    { label: 'Experience delivered', value: 'Gamified, interactive 3D virtual tour of the institute' },
    { label: 'Channels', value: 'Web link' },
    { label: 'Programmes', value: 'CTEVT diplomas in civil engineering, geomatics engineering, hotel management and agriculture' },
    { label: 'Spaces captured', value: 'Entrance, workshops, labs, classrooms and campus grounds' },
    { label: 'Location', value: 'Kadaghari, Kathmandu' },
    { label: 'Date', value: 'June 2026' },
    { label: 'Methods', value: 'Handheld SLAM laser scanning, Gaussian splatting' },
  ],
  embedUrl: null,
  location: 'Kadaghari, Kathmandu',
  date: '2026-06',
  embedDemo: 'madan',
  embedCaption: 'Step into the workshops and labs.',
  challenge:
    "Technical institutes need to show facilities such as workshops and labs, and photos don't convey their scale, equipment or atmosphere well. For students choosing a practical career, those spaces are the deciding factor.",
  story:
    'We built the tour around hands-on learning: leading visitors from the entrance into the workshops and labs where students will actually train. The tour opens at the entrance, then goes straight to the workshops and labs, with the classrooms and the campus grounds after them.',
  built:
    'We captured the institute and produced an interactive 3D tour of its spaces. Workshops were scanned with their machines and benches in place, so a visitor can see the equipment at its real size, and the surveying and engineering labs with the instruments students learn on.',
  received: 'A shareable interactive 3D tour of the institute, with a link for the website and social media and a QR code for admissions material.',
  results:
    'Prospective students and their families can walk the workshops and labs from one link before they visit, and the admissions team sends the same link and QR code in reply to enquiries.',
  resultsPending: 'Tour visits and admissions enquiries since launch.',
  clientVoicePending: 'A quote from the institute, with written permission.',
  // Views from our own 3D capture of the campus (2026-12-10).
  gallery: [
    { src: '/assets/images/case-madan-ashrit-polytechnic/gallery-computer-lab.webp', alt: 'Computer lab at Madan Ashrit Memorial Polytechnic Institute with rows of workstations', caption: 'The computer lab, as students see it in the 3D tour.' },
    { src: '/assets/images/case-madan-ashrit-polytechnic/gallery-floor-lobby.webp', alt: 'Upper-floor lobby with classroom doors at Madan Ashrit Memorial Polytechnic Institute', caption: 'An upper-floor lobby with the classroom doors around it.' },
    { src: '/assets/images/case-madan-ashrit-polytechnic/gallery-stairs.webp', alt: 'Staircase at Madan Ashrit Memorial Polytechnic Institute', caption: 'One of the staircases between the floors.' },
    { src: '/assets/images/case-madan-ashrit-polytechnic/gallery-entrance.webp', alt: 'Doorway onto the balcony at Madan Ashrit Memorial Polytechnic Institute, with the institute sign outside', caption: 'A doorway onto the balcony, with the institute sign outside.' },
  ],
  used: [{ label: '3D virtual tours', path: '/services/immersive-experiences/3d-virtual-tours/' }],
  industry: { label: 'Education', path: '/industries/education/' },
  nextSlug: 'basera-boutique-hotel-3d-experience',
};
