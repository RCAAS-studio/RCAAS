'use client';
import { useState } from 'react';
import { Header } from './Header';
import { ProjectPlannerModal } from './ProjectPlannerModal';
import type { RoutePath } from '../types';
import { mainHref } from '../../../lib/hosts';
import '../rcaas.out.css';

/** rcaas.tech's own nav on the tours pages (2026-12-18, the owner: one site, not two products).
 *  Every link goes back to rcaas.tech (`mainHref`), Live tours is lit, and Plan your experience
 *  opens the same planner. `.rcaas` scopes the nav's styles and lets the page scroll the window,
 *  which the nav's fold and scan line follow. The wrapper sticks itself (a sticky nav can't leave
 *  its parent) and is see-through (`.rcaas` paints white for rcaas.tech's pages). */
export function PublicNav() {
  const [planner, setPlanner] = useState(false);
  return (
    <div className="rcaas" style={{ position: 'sticky', top: 0, zIndex: 50, background: 'transparent' }}>
      <Header
        currentPath={'/gallery/' as RoutePath}
        hrefFor={mainHref}
        onNavigate={(path) => window.location.assign(mainHref(path))}
        onOpenPlanner={() => setPlanner(true)}
      />
      <ProjectPlannerModal isOpen={planner} onClose={() => setPlanner(false)} />
    </div>
  );
}
