import { IMG } from '../../data/images';
import type { BlogPost } from './types';

// News. Facts from the site's confirmed copy (About, How we work, case studies); written 2026-12-09.
export const introducingRcaas: BlogPost = {
  slug: 'introducing-rcaas-technology',
  title: "Introducing RCAAS Technology: turning Nepal's places into experiences",
  metaTitle: 'Introducing RCAAS Technology',
  summary:
    'Who we are, why we started and what we create: engineers and game developers turning real places in Nepal into 3D experiences, stories and digital twins.',
  category: 'news',
  author: null,
  published: '2026-11-18',
  heroImage: { src: IMG['how-we-work/capture'], alt: 'A member of the RCAAS team capturing a space with a handheld laser scanner' },
  relatedWork: [
    { label: 'Chilancho Stupa', path: '/work/chilancho-stupa-digital-heritage/' },
    { label: 'Basera Boutique Hotel', path: '/work/basera-boutique-hotel-3d-experience/' },
  ],
  relatedServices: [{ label: 'What we create', path: '/services/' }],
  draft: false,
  body: [
    {
      type: 'p',
      text: 'RCAAS stands for Reality Capture as a Service. We started with a simple observation: the places that matter most in Nepal, its hotels, campuses, temples and stupas, are shown to the world in a handful of photos. People choose where to stay, where to study and what to visit from pictures that show only what the photographer pointed at. We wanted to let them step inside instead.',
    },
    { type: 'h2', text: 'Two disciplines, one team' },
    {
      type: 'p',
      text: 'Our team is geomatics engineers and game developers. The engineers bring survey practice: laser scanning, drone mapping and the habit of checking that a model is the right size. The game developers bring real-time 3D: how a space should feel to move through, where to guide the eye, and how to make it run smoothly on a phone. A tour needs both, accurate enough to trust and good enough to enjoy.',
    },
    { type: 'h2', text: 'What we create' },
    {
      type: 'list',
      items: [
        'Immersive experiences: photorealistic 3D tours people walk through in a browser, with hotspots, booking and enquiry buttons inside the space.',
        'Visual storytelling: fly-through films and stills made from the same capture, for websites, social media and exhibitions.',
        'Digital twins and survey: measured 3D records of buildings and sites, for planning, renovation and conservation.',
        'Game worlds and assets: real places and objects prepared for real-time engines.',
      ],
    },
    { type: 'h2', text: 'Our first projects' },
    {
      type: 'p',
      text: 'We began with Chilancho Stupa in Kirtipur as in-house research: a historic chaitya complex recorded in 3D so it can be studied and explored long after today. Since then we have captured two educational institutions, Nepathya School and College in Tilottama and Madan Ashrit Memorial Polytechnic Institute in Kadaghari, and Basera Boutique Hotel in Babar Mahal, whose lobby, rooftop pool and banquet hall guests can now explore before they book.',
    },
    { type: 'h2', text: "What's next" },
    {
      type: 'p',
      text: 'We are opening RCAAS Studio, our platform for hosting, sharing and embedding 3D experiences, to early clients, continuing our heritage work, and looking for partners: tourism boards, schools, architects and conservation groups who want their places seen as they really are. Our office is in Chakupat, Lalitpur. If you have a place with a story to tell, we would like to hear about it.',
    },
  ],
};
