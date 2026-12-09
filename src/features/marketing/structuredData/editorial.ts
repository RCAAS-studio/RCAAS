import { TEAM_MEMBERS, isMemberPublished, personId } from '../content/team';
import { PUBLISHED_POSTS, postPath } from '../content/blog';
import type { GraphContext } from './types';

export function addEditorialSchema(context: GraphContext): boolean {
  const { blogRoute, graphItems } = context;
  if (blogRoute?.kind === 'hub') {
    graphItems.push({
      '@type': 'Blog',
      '@id': 'https://rcaas.tech/blog/#blog',
      url: 'https://rcaas.tech/blog/',
      name: 'Stories from the field',
      description: 'Stories from RCAAS Technology: behind-the-scenes capture days, project launches, ideas and events from our work turning real places into 3D experiences.',
      publisher: { '@id': 'https://rcaas.tech/#organization' },
      inLanguage: 'en-GB',
      blogPost: PUBLISHED_POSTS.map((post) => ({
        '@type': 'BlogPosting',
        '@id': `https://rcaas.tech${postPath(post)}#post`,
        url: `https://rcaas.tech${postPath(post)}`,
        headline: post.title,
        datePublished: post.published,
      })),
    });

    graphItems.push({
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://rcaas.tech/' },
        { '@type': 'ListItem', position: 2, name: 'Blog', item: 'https://rcaas.tech/blog/' },
      ],
    });
    return true;
  } else if (blogRoute?.kind === 'post') {
    const post = blogRoute.post;
    const postUrl = `https://rcaas.tech${postPath(post)}`;
    const author = TEAM_MEMBERS.find((member) => member.slug === post.author);
    graphItems.push({
      '@type': 'BlogPosting',
      '@id': `${postUrl}#post`,
      url: postUrl,
      mainEntityOfPage: postUrl,
      headline: post.title,
      description: post.summary,
      ...(post.heroImage.src.includes('placeholder') ? {} : { image: `https://rcaas.tech${post.heroImage.src}` }),
      ...(post.published ? { datePublished: post.published, dateModified: post.updated ?? post.published } : {}),
      ...(author && isMemberPublished(author) ? { author: { '@id': personId(author) } } : {}),
      publisher: { '@id': 'https://rcaas.tech/#organization' },
      articleSection: post.category,
      ...(post.aboutPlace ? { about: { '@type': 'Place', name: post.aboutPlace } } : {}),
      isPartOf: { '@id': 'https://rcaas.tech/blog/#blog' },
      inLanguage: 'en-GB',
    });

    graphItems.push({
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://rcaas.tech/' },
        { '@type': 'ListItem', position: 2, name: 'Blog', item: 'https://rcaas.tech/blog/' },
        { '@type': 'ListItem', position: 3, name: post.title, item: postUrl },
      ],
    });
    return true;
  }
  return false;
}
