'use client';

import { AnimatePresence, motion } from 'framer-motion';
import { useRef, useState } from 'react';
import { logout, ROLE_NAME } from '../../lib/api';
import { ThemeToggle } from '../../components/ui/ThemeToggle';
import { PasswordChange } from '../auth/PasswordChange';
import { useSession } from '../auth/useSession';
import { useClickOutside } from '../../hooks/useClickOutside';
import { useEscape } from '../../hooks/useEscape';

/**
 * The signed-in person's menu, on every studio page's top bar (Projects, a
 * project's home, website, reservations, the editor; the printable report and
 * plan sheets have a plain Log out that calls signOut). Profile and Settings
 * open a side panel; Log out ends the session and goes to /login.
 * `beforeLogout` lets a page stop it (the editor asks when edits are unsaved).
 * The shared team sign-in has no account: it still gets Log out.
 */
/** End the session and go to sign-in; replace, so Back can't return to a signed-in page. */
export async function signOut() {
  await logout().catch(() => {});
  location.replace('/login');
}

export function StudioAccount({ beforeLogout }: { beforeLogout?: () => Promise<boolean> }) {
  const [user, setUser] = useSession();
  const [menuOpen, setMenuOpen] = useState(false);
  const [detailView, setDetailView] = useState<'profile' | 'settings' | null>(null);
  const [leaving, setLeaving] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const closeMenu = () => { setMenuOpen(false); setDetailView(null); };
  useClickOutside([menuRef], closeMenu);
  useEscape(closeMenu, menuOpen || !!detailView);

  const handleLogout = async () => {
    closeMenu();
    if (beforeLogout && !(await beforeLogout())) return;
    setLeaving(true);
    setUser(null);
    await signOut();
  };

  if (!user) {
    return (
      <div className="ed2-account">
        <button type="button" className="ed2-user-trigger" onClick={handleLogout} disabled={leaving}>
          {leaving ? 'Logging out…' : 'Log out'}
        </button>
      </div>
    );
  }

  const initials = user.name.split(' ').filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? '').join('') || 'U';

  return (
    <div className="ed2-account" ref={menuRef}>
      <button
        type="button"
        className="ed2-user-trigger"
        onClick={() => setMenuOpen((open) => !open)}
        aria-expanded={menuOpen}
        aria-haspopup="menu"
        aria-label={`Account: ${user.name}`}
      >
        <span className="ed2-avatar" aria-hidden>{initials}</span>
        <span className="ed2-user-name">{user.name}</span>
        <svg viewBox="0 0 20 20" className={menuOpen ? 'ed2-caret open' : 'ed2-caret'} aria-hidden>
          <path d="M5 7.5 10 12.5 15 7.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      <AnimatePresence>
        {menuOpen && !detailView && (
          <motion.div
            className="ed2-user-menu"
            role="menu"
            aria-label="Account"
            initial={{ opacity: 0, y: -8, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.96, transition: { duration: 0.12 } }}
            transition={{ type: 'spring', stiffness: 320, damping: 24 }}
          >
            <p className="ed2-user-who"><b>{user.name}</b><span>{user.email}</span><span>{ROLE_NAME[user.role] ?? user.role}</span></p>
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- the studio’s 3D renderer is a page singleton: leave with a full page load */}
            <a className="ed2-user-option" role="menuitem" href="/studio">All projects</a>
            <button type="button" role="menuitem" className="ed2-user-option" onClick={() => { setMenuOpen(false); setDetailView('profile'); }}>Profile</button>
            <button type="button" role="menuitem" className="ed2-user-option" onClick={() => { setMenuOpen(false); setDetailView('settings'); }}>Settings</button>
            <button type="button" role="menuitem" className="ed2-user-option ed2-user-option-danger" onClick={handleLogout} disabled={leaving}>
              {leaving ? 'Logging out…' : 'Log out'}
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {detailView && (
          <motion.div
            className="ed2-account-backdrop"
            onClick={closeMenu}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
          >
            <motion.aside
              className="ed2-account-drawer open"
              role="dialog"
              aria-modal="true"
              aria-label={detailView === 'profile' ? 'Profile' : 'Settings'}
              onClick={(event) => event.stopPropagation()}
              initial={{ x: 42, opacity: 0 }}
              animate={{ x: 0, opacity: 1 }}
              exit={{ x: 42, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 260, damping: 24 }}
            >
              <div className="ed2-account-drawer-header">
                <div className="ed2-account-drawer-meta">
                  <span className="ed2-avatar" aria-hidden>{initials}</span>
                  <div>
                    <div className="ed2-account-label">{detailView === 'profile' ? 'Profile' : 'Settings'}</div>
                    <div className="ed2-account-email">{user.email}</div>
                  </div>
                </div>
                <button type="button" className="ed2-account-close" onClick={closeMenu} aria-label="Close panel">×</button>
              </div>

              <div className="ed2-account-drawer-body">
                {detailView === 'profile' ? (
                  <div className="ed2-sheet-list">
                    <div><span>Name</span><strong>{user.name}</strong></div>
                    <div><span>Email</span><strong>{user.email}</strong></div>
                    <div><span>Role</span><strong>{ROLE_NAME[user.role] ?? user.role}</strong></div>
                  </div>
                ) : (
                  <>
                    <div className="ed2-sheet-list">
                      <div><span>Theme</span><ThemeToggle className="ed2-theme" /></div>
                    </div>
                    <PasswordChange cls="ed2" email={user.email} />
                  </>
                )}
              </div>

              <div className="ed2-account-drawer-footer">
                <button type="button" className="ed2-account-dismiss" onClick={closeMenu}>Close</button>
                <button type="button" className="ed2-user-option ed2-user-option-danger" onClick={handleLogout} disabled={leaving}>Log out</button>
              </div>
            </motion.aside>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
