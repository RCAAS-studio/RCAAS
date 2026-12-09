import { notFound, permanentRedirect } from 'next/navigation';
import { INDUSTRY_CONTENT } from '@/features/marketing/content/industries';
import { IndustryEntry } from '@/features/marketing/industries/IndustryEntry';
import { marketingMetadata } from '@/features/marketing/routing/metadata';

type Props = { params: Promise<{ slug: string }> };
// Sectors removed on 2026-12-09 go where their visitors' questions are answered now.
const REMOVED: Record<string, string> = {
  gaming: '/services/game-worlds-assets/',
  factories: '/services/digital-twins/',
  'non-life-insurance': '/industries/'
};
export function generateStaticParams() {
  return [...INDUSTRY_CONTENT.map(industry => industry.slug), ...Object.keys(REMOVED)].map(slug => ({ slug }));
}
async function industryFor(params: Props['params']) {
  const { slug } = await params;
  const industry = INDUSTRY_CONTENT.find(item => item.slug === slug);
  if (!industry) {
    if (REMOVED[slug]) permanentRedirect(REMOVED[slug]);
    notFound();
  }
  return industry;
}
export async function generateMetadata({ params }: Props) {
  const industry = await industryFor(params);
  return marketingMetadata(`/industries/${industry.slug}/`);
}
export default async function Page({ params }: Props) {
  const industry = await industryFor(params);
  return <IndustryEntry slug={industry.slug} />;
}
