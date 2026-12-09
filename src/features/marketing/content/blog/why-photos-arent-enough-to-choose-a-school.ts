import { IMG } from '../../data/images';
import type { BlogPost } from './types';

// Ideas. Written 2026-12-09 from the two campus case studies; no client figures or quotes.
export const photosArentEnough: BlogPost = {
  slug: 'why-photos-arent-enough-to-choose-a-school',
  title: "Why photos aren't enough to choose a school",
  summary:
    'Families in Nepal often choose a school or college without visiting. What a 3D campus tour changes, drawn from our work with two educational institutions.',
  category: 'ideas',
  author: null,
  published: '2026-12-02',
  heroImage: { src: IMG['case-cards/nepathya-school-and-college'], alt: '3D view of the Nepathya School and College campus' },
  relatedWork: [
    { label: 'Nepathya School and College', path: '/work/nepathya-school-college-3d-campus-tour/' },
    { label: 'Madan Ashrit Memorial Polytechnic Institute', path: '/work/madan-ashrit-polytechnic-3d-campus-tour/' },
  ],
  relatedIndustries: [{ label: 'Education', path: '/industries/education/' }],
  draft: false,
  body: [
    { type: 'h2', text: 'The decision families face' },
    {
      type: 'p',
      text: 'Choosing a school or college is one of the biggest decisions a family makes, and in Nepal it is often made from far away. A student in a hill district looks at colleges in the valley; a family abroad chooses a school for a child staying with relatives; parents compare institutions in two cities they cannot visit in one weekend. Most of them decide from a prospectus, a website and what other people say.',
    },
    { type: 'h2', text: "What prospectus photos can't show" },
    {
      type: 'p',
      text: 'Prospectus photos look much the same from one school to the next: a smiling group, a bright classroom, a computer lab shot from its best corner. They cannot show how big the classrooms really are, how far the lab is from the library, whether the grounds are shaded, or what the workshop looks like with its machines in place. Those are exactly the things a family wants to know, and the things that make one campus different from another.',
    },
    { type: 'h2', text: 'What we built for two institutions' },
    {
      type: 'p',
      text: 'For Nepathya School and College in Tilottama, Rupandehi, we designed the tour as a family’s first visit: from the gate and the grounds into the classrooms, then the labs and the library. For Madan Ashrit Memorial Polytechnic Institute in Kadaghari, where students train for practical careers, the tour goes straight from the entrance to the workshops and labs, captured with the equipment in place so it can be seen at its real size. Both open from one link in a browser, with nothing to install.',
    },
    { type: 'h2', text: 'How schools can use a tour in admissions season' },
    {
      type: 'list',
      items: [
        'Put it on the admissions page, so the campus is the first thing an applicant sees.',
        'Send the link with every enquiry reply, in WhatsApp and by email.',
        'Print a QR code on brochures, banners and the prospectus.',
        'Open it at education fairs on a tablet or a big screen, so families walk the campus at your stand.',
        'Use it at orientation, so new students know their way round before the first day.',
      ],
    },
    {
      type: 'p',
      text: 'A tour does not replace a visit. It makes the visit count: families who come have already seen the campus and come with better questions, and those who cannot come still get an honest picture of the place.',
    },
  ],
};
