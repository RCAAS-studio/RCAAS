'use client';

import { useEffect, useState } from 'react';
import { getSession } from '../../lib/api';

/**
 * Studio pages are for signed-in team members. Signed-out visitors go to
 * /login and come back to `next`. Resolves true once it's fine to render.
 * If the API can't be reached at all it lets the page through — the page
 * then shows its own "server isn't answering" state, and every write is
 * refused server-side anyway.
 */
export function useStudioSession(next: string): boolean {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    const check = () => getSession()
      .then((s) => {
        if (s?.authenticated) setOk(true);
        // replace, not router.replace: a page restored from the back/forward cache must not stay
        else location.replace(`/login?next=${encodeURIComponent(next)}`);
      })
      .catch(() => setOk(true));
    check();
    // Back after logging out restores the page from the browser's cache without running this again.
    const restored = (e: PageTransitionEvent) => { if (e.persisted) check(); };
    window.addEventListener('pageshow', restored);
    return () => window.removeEventListener('pageshow', restored);
  }, [next]);
  return ok;
}
