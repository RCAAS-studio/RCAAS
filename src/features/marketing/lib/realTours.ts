import { apiUrl, getGalleryProjects, type GalleryProject } from '../../../lib/api';

// The real tour replaces SplatEmbed's canvas demo once it's live (2026-12-11): a published project
// whose tour address starts with the demo's id ("baseras" for basera, "chilancho-stupa" for chilancho),
// with a space whose scan is on the server. No such project (or no API, as on the Pages copy): the
// canvas demo stays. One request per page, shared by every card on it.
// ponytail: matched by address prefix; give SplatEmbed's DemoSpace a project id if two projects ever share one.
let realTours: Promise<GalleryProject[] | null> | null = null;
export const loadRealTours = () => (realTours ??= getGalleryProjects().catch(() => null));

export function realTourFor(list: GalleryProject[] | null, demo: string) {
  const project = list?.find((p) => !p.single && [p.id, p.address].some((a) => a?.startsWith(demo)));
  const space = project?.spaces.find((s) => !s.pending);
  return project && space ? { title: project.title, space: space.id, poster: apiUrl(space.thumb ?? project.cover) } : null;
}
