import type { CaseStudyContent } from './types';

// Launch rule: a case study missing its 3D link, location or date, or still showing a [[TBI]]/[[TBC]], stays draft (noindex, with a notice).
const shownText = (s: CaseStudyContent) => [s.titleTag, s.metaDescription, s.h1, s.heroResult, s.embedCaption, s.challenge, s.story, s.built, s.received, s.usedPending ?? '', ...s.snapshot.map((row) => row.value), ...s.gallery.flatMap((photo) => [photo.alt, photo.caption])];
export const isCaseStudyPublished = (study: CaseStudyContent) =>
  Boolean(study.embedUrl && study.location && study.date) &&
  !shownText(study).some((text) => text.includes('[['));
