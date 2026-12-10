import type { RoutePath } from '../../types';

// A case study (spec §6.8), following the story template:
// Snapshot → Live experience → Challenge → Story → What we built → Results → Client voice → Gallery → What we used → Next.
export interface CaseStudyContent {
  slug: string;
  // Shown on the nav's Work menu (2026-10-26, from the old site's list; Chilancho to confirm).
  status: 'completed' | 'in-progress';
  // Breadcrumb label and short name.
  name: string;
  titleTag: string;
  metaDescription: string;
  h1: string;
  heroResult: string;
  industryLabel: string;
  image: string;
  imageAlt: string;
  // Schema.org type and name for the place the project is about.
  placeType: string;
  placeName: string;
  snapshot: { label: string; value: string }[];
  // Launch rule: without a location and date the page stays draft (the 3D link is optional).
  embedUrl: string | null;
  location: string | null;
  date: string | null;
  embedDemo: 'chilancho' | 'basera' | 'nepathya' | 'madan';
  embedCaption: string;
  challenge: string;
  story: string;
  built: string;
  received: string;
  // Omitted from the page until real; kept here so the gaps stay visible in review.
  resultsPending: string;
  clientVoicePending: string;
  results?: string;
  clientVoice?: { quote: string; name: string; role: string };
  // Photos of the place; the section is hidden while there are none. `credit` for photos not taken by RCAAS.
  gallery: { src: string; alt: string; caption: string; credit?: { name: string; license: string; url: string } }[];
  used: { label: string; path: RoutePath }[];
  usedPending?: string;
  industry: { label: string; path: RoutePath };
  nextSlug: string;
}
