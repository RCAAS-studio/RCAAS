import React from 'react';
import { motion } from 'framer-motion';
import { RoutePath } from '../types';
import { FaqDetails } from './FaqDetails';
import { buttonClass, eyebrowClass, pageShellClass } from './ui';

// Shared building blocks for the marketing pages: motion, links, headings, FAQ lists, buttons.

export const fadeUp = {
  initial: { opacity: 0, y: 16 },
  whileInView: { opacity: 1, y: 0 },
  viewport: { once: true, margin: '-60px' },
  transition: { duration: 0.45 },
};

export const linkHandler = (onNavigate: (path: RoutePath) => void, path: RoutePath) => (e: React.MouseEvent) => {
  e.preventDefault();
  onNavigate(path);
};

export const SectionHeading: React.FC<{ eyebrow: string; title: string; className?: string }> = ({
  eyebrow,
  title,
  className = 'max-w-2xl mb-10',
}) => (
  <motion.div {...fadeUp} className={className}>
    <span className={eyebrowClass}>{eyebrow}</span>
    <h2 className="text-2xl sm:text-3xl md:text-4xl font-bold tracking-tight text-ink font-display mt-1 text-balance">
      {title}
    </h2>
  </motion.div>
);

export interface GuideFaqItem {
  question: string;
  answer: React.ReactNode;
  extra?: React.ReactNode;
}

// Site-wide FAQ accordion (FaqDetails): answers stay in the DOM (<details>), so the text is in the
// page HTML (CLAUDE.md); opening animates on top of that.
export const FaqList: React.FC<{ items: GuideFaqItem[]; className?: string; firstOpen?: boolean }> = ({
  items,
  className = '',
  firstOpen = true,
}) => (
  <div className={`space-y-3 ${className}`}>
    {items.map((faq, idx) => (
      <FaqDetails key={faq.question} question={faq.question} index={idx} defaultOpen={firstOpen && idx === 0}>
        {faq.answer}
        {faq.extra}
      </FaqDetails>
    ))}
  </div>
);

export const GuideFaq: React.FC<{ faqs: GuideFaqItem[]; title?: string }> = ({ faqs, title = 'Common questions' }) => (
  <section className="mb-20 sm:mb-28">
    <SectionHeading eyebrow="Answers" title={title} className="max-w-3xl mx-auto mb-10 text-center" />
    <FaqList items={faqs} className="max-w-3xl mx-auto" />
  </section>
);

// Band-sized buttons and the page shell, from the shared design-system helpers.
export const primaryButtonClass = buttonClass('primary', 'lg', 'w-full sm:w-auto');
export const secondaryButtonClass = buttonClass('secondary', 'lg', 'w-full sm:w-auto');
export { pageShellClass };
