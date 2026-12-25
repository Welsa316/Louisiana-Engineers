/**
 * The two shells of the MEST Network. Public pages share the site's header
 * grammar, with a Menu sheet on phones. Signed-in pages get the application
 * shell: a rail on desktop (icons only at tablet widths) and a labelled tab
 * bar with a Menu sheet on phones (03 sections 3.2 and 12).
 *
 * Both take a `headerSlot` for controls other features mount without editing
 * this file (the notification bell, Task 18).
 */

import { useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router";
import { ArrowUpRight, Menu as MenuIcon, UserRound } from "lucide-react";
import type { SessionUser } from "@shared/types/auth";
import { LogoLetters, LogoMark } from "../../components/Logo";
import { accountLabel, accountPath, isSignedOutState, SignOutAction } from "../features/auth/shared";
import { isAdminOnly } from "../lib/admin-only";
import { useMeta } from "../lib/meta";
import { useSession } from "../lib/session";
import { Empty, Notice, Sheet } from "../ui/ui";
import { InAppShell } from "./in-app";
import { navFor, type NavBadges, type NavItem } from "./nav";
import { WhatsAppButton } from "../../components/WhatsAppButton";
import { whatsappGroup } from "../../content/site";

/* ---------- Shared pieces ---------- */

/**
 * After a client-side navigation, move focus to the new page's `main` (it
 * has tabIndex -1), so keyboard and screen-reader users start at the new
 * content instead of on the link they used. The document's first load
 * (the router's "default" location) is left alone, so the skip link stays
 * the first Tab stop.
 *
 * The check is on the location, not on this component's first render: a
 * navigation between layouts (the public pages and the directory) mounts a
 * new shell, whose first render is already a navigation.
 */
function useFocusMainOnNavigate(): void {
  const { pathname, key } = useLocation();
  const firstLoad = key === "default";
  useEffect(() => {
    if (firstLoad) return;
    document.getElementById("main")?.focus({ preventScroll: true });
  }, [pathname, firstLoad]);
}

/** The menu sheet's first line: who is signed in, by first name once onboarding has one. */
function signedInAs(user: SessionUser): string {
  return user.firstName ? `Signed in as ${user.firstName}` : "You are signed in";
}

/** "Amira" when the profile has a first name, otherwise what kind of member they are. */
function displayName(user: SessionUser): string {
  return user.firstName ?? kindLabel(user);
}

/* ---------- Public shell ---------- */

/* The desktop header carries a Join button, so its nav leaves Join out; the phone sheet lists it. */
const PUBLIC_NAV = [
  { to: "/directory", label: "Directory" },
  { to: "/mentorship", label: "Mentorship" },
];
const JOIN_NAV = { to: "/join", label: "Join the network" };

const FOOTER_NAV = [
  { to: "/directory", label: "Directory" },
  { to: "/mentorship", label: "Mentorship" },
  { to: "/guidelines", label: "Community guidelines" },
  { to: "/privacy", label: "Privacy" },
];

export function PublicShell({ children, headerSlot }: { children: ReactNode; headerSlot?: ReactNode }) {
  const { user, status } = useSession();
  useFocusMainOnNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const closeMenu = () => setMenuOpen(false);
  // "Join the network" means nothing to someone already signed in.
  const menuNav = user ? PUBLIC_NAV : [...PUBLIC_NAV, JOIN_NAV];
  // No "Finish signing up" button on the onboarding page itself: it would
  // point at the current page (and it crowds the phone header there).
  const { pathname, state } = useLocation();
  const signedOut = !user && isSignedOutState(state);
  const onAccountPage = user ? pathname === accountPath(user) || pathname.startsWith(`${accountPath(user)}/`) : false;

  return (
    <>
      <header className="pn-header">
        <div className="shell pn-header-inner">
          <div className="flex items-center gap-3">
            <a href="/" className="wordmark" aria-label="MEST, Muslim Engineers in Science & Tech. Main site">
              <LogoMark className="wordmark-mark" />
              <LogoLetters className="wordmark-letters" />
            </a>
            <Link to="/" className="pn-header-section">
              Network
            </Link>
          </div>
          <nav aria-label="Network" className="nav-links">
            {PUBLIC_NAV.map((item) => (
              <NavLink key={item.to} to={item.to} className="nav-link">
                {item.label}
              </NavLink>
            ))}
          </nav>
          <div className="pn-header-actions">
            {headerSlot}
            {status === "loading" ? null : user ? (
              <>
                {onAccountPage ? null : (
                  <Link to={accountPath(user)} className="btn btn-outline pn-header-account">
                    {accountLabel(user)}
                    <ArrowUpRight size={15} aria-hidden="true" />
                  </Link>
                )}
                <SignOutAction className="nav-link pn-header-signout" />
              </>
            ) : (
              <>
                <NavLink to="/signin" className="nav-link hidden md:inline-flex">
                  Sign in
                </NavLink>
                <Link to="/join" className="btn btn-outline">
                  Join
                  <ArrowUpRight size={15} aria-hidden="true" />
                </Link>
              </>
            )}
            <button
              type="button"
              className="pn-icon-btn pn-header-menu"
              aria-label="Menu"
              aria-haspopup="dialog"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen(true)}
            >
              <MenuIcon size={20} aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>
      <Sheet open={menuOpen} onClose={closeMenu} title="Menu">
        {user ? <p className="pn-menu-who t-small text-fg-2">{signedInAs(user)}</p> : null}
        <nav aria-label="Network menu" className="pn-menu-list">
          {/* On phones the header has room for the logo and the menu only, so the account link lives here. */}
          {user && !onAccountPage ? (
            <Link to={accountPath(user)} className="pn-menu-link" onClick={closeMenu}>
              {accountLabel(user)}
            </Link>
          ) : null}
          {menuNav.map((item) => (
            <NavLink key={item.to} to={item.to} className="pn-menu-link" onClick={closeMenu}>
              {item.label}
            </NavLink>
          ))}
          {!user && (
            <NavLink to="/signin" className="pn-menu-link" onClick={closeMenu}>
              Sign in
            </NavLink>
          )}
          <a href="/" className="pn-menu-link">
            MEST main site
          </a>
          {whatsappGroup ? (
            <a href={whatsappGroup} className="pn-menu-link" target="_blank" rel="noopener noreferrer">
              WhatsApp group
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          ) : null}
          {user ? <SignOutAction className="pn-menu-link" onDone={closeMenu} /> : null}
        </nav>
      </Sheet>
      <main id="main" tabIndex={-1}>
        {signedOut ? (
          <div className="shell pt-6" role="status">
            <Notice tone="ok">You are signed out.</Notice>
          </div>
        ) : null}
        {children}
      </main>
      <footer className="border-t border-[var(--pn-line)] pb-16">
        <div className="shell py-10 flex flex-wrap items-center justify-between gap-4 text-fg-2 t-small">
          <span>Muslim Engineers in Science &amp; Tech · MEST Network</span>
          <nav aria-label="Footer" className="flex flex-wrap gap-x-6 gap-y-2">
            {FOOTER_NAV.map((item) => (
              <Link key={item.to} to={item.to} className="link link-quiet">
                {item.label}
              </Link>
            ))}
            <a href="/" className="link link-quiet">
              Main site
            </a>
          </nav>
        </div>
      </footer>
    </>
  );
}

/* ---------- App shell ---------- */

function kindLabel(user: SessionUser): string {
  if (user.kind === "student") return "Student";
  if (user.kind === "professional") return "Professional";
  return isAdminOnly(user) ? "Administrator" : "Member";
}

function statusLine(user: SessionUser): string {
  // An administrator with no profile is already named "Administrator".
  if (isAdminOnly(user)) return "Signed in";
  if (user.isAdmin) return "Administrator";
  if (user.kind !== "professional") return "Signed in";
  if (user.approvalState === "pending") return "Waiting for review";
  if (user.approvalState === "declined") return "Not approved";
  return "Approved";
}

function RailLink({ item, count }: { item: NavItem; count?: number }) {
  return (
    <NavLink to={item.to} end={item.end} className="pn-rail-link" title={item.label}>
      <item.icon size={18} aria-hidden="true" />
      <span>{item.label}</span>
      {count ? (
        <span className="pn-rail-count">
          {count}
          <span className="sr-only"> new</span>
        </span>
      ) : null}
    </NavLink>
  );
}

export function AppShell({
  children,
  headerSlot,
  badges = {},
}: {
  children: ReactNode;
  headerSlot?: ReactNode;
  badges?: NavBadges;
}) {
  const { user } = useSession();
  const [menuOpen, setMenuOpen] = useState(false);
  const closeMenu = () => setMenuOpen(false);
  useFocusMainOnNavigate();
  // Guards render the shell only for a signed-in member; this keeps the
  // types honest if it is ever mounted elsewhere.
  if (!user) return null;
  const nav = navFor(user);
  const home = accountPath(user);

  return (
    <InAppShell.Provider value={true}>
    <div className="pn-app">
      <aside className="pn-rail" aria-label="Network">
        <div className="pn-rail-brand">
          <Link to={home} className="wordmark" aria-label="MEST Network, your home">
            <LogoMark className="wordmark-mark" />
            <LogoLetters className="wordmark-letters" />
          </Link>
        </div>
        <div className="pn-rail-user">
          <span className="pn-rail-user-icon" aria-hidden="true">
            <UserRound size={18} />
          </span>
          <div className="min-w-0">
            <div className="pn-rail-user-name truncate">{displayName(user)}</div>
            <div className="pn-rail-user-role">
              {user.firstName ? `${kindLabel(user)} · ${statusLine(user)}` : statusLine(user)}
            </div>
          </div>
        </div>
        <nav aria-label="Sections">
          {nav.groups.map((group) => (
            <div className="pn-rail-group" key={group.label}>
              <span className="pn-rail-group-label">{group.label}</span>
              {group.items.map((item) => (
                <RailLink key={item.id} item={item} count={badges[item.id]} />
              ))}
            </div>
          ))}
        </nav>
        <div className="pn-rail-foot">
          <SignOutAction className="btn btn-ghost btn-sm justify-start" />
        </div>
      </aside>

      <main id="main" className="pn-main" tabIndex={-1}>
        {/* One header row at every width, so the slot (the notification bell)
            mounts once: the logo and label are phone-only, and with no slot
            the row is phone-only too. */}
        <div className={headerSlot ? "pn-main-head" : "pn-main-head md:hidden"} data-testid="app-head">
          <Link to={home} className="wordmark md:hidden" aria-label="MEST Network, your home">
            <LogoMark className="wordmark-mark" />
          </Link>
          <div className="flex items-center gap-3">
            <span className="t-small text-fg-2 md:hidden truncate max-w-[12rem]">{displayName(user)}</span>
            {headerSlot}
          </div>
        </div>
        <div className="pn-main-inner">{children}</div>
      </main>

      <nav className="pn-tabbar" aria-label="Sections, tab bar">
        {nav.tabs.map((item) => (
          <NavLink key={item.id} to={item.to} end={item.end}>
            <item.icon size={20} aria-hidden="true" />
            {item.tabLabel ?? item.label}
            {badges[item.id] ? (
              <span className="pn-rail-count">
                {badges[item.id]}
                <span className="sr-only"> new</span>
              </span>
            ) : null}
          </NavLink>
        ))}
        <button type="button" aria-haspopup="dialog" aria-expanded={menuOpen} onClick={() => setMenuOpen(true)}>
          <MenuIcon size={20} aria-hidden="true" />
          Menu
        </button>
      </nav>

      <Sheet open={menuOpen} onClose={closeMenu} title="Menu">
        <p className="pn-menu-who t-small text-fg-2">{signedInAs(user)}</p>
        <nav aria-label="More sections" className="pn-menu-list">
          {nav.menu.map((item) => (
            <NavLink key={item.id} to={item.to} end={item.end} className="pn-menu-link" onClick={closeMenu}>
              <item.icon size={18} aria-hidden="true" />
              <span>{item.label}</span>
              {badges[item.id] ? <span className="pn-rail-count">{badges[item.id]}</span> : null}
            </NavLink>
          ))}
          <SignOutAction className="pn-menu-link" onDone={closeMenu} />
        </nav>
      </Sheet>
    </div>
    </InAppShell.Provider>
  );
}

/* ---------- Layout routes ---------- */

export function PublicLayout({ headerSlot }: { headerSlot?: ReactNode }) {
  return (
    <>
      <PublicShell headerSlot={headerSlot}>
        <Outlet />
      </PublicShell>
      {/* Wide screens only: on phones the public pages' forms and bottom bars
          fill that corner, and the menu carries the link. Not in the app shell. */}
      <WhatsAppButton wideOnly />
    </>
  );
}

export function AppLayout({ headerSlot, badges }: { headerSlot?: ReactNode; badges?: NavBadges }) {
  return (
    <AppShell headerSlot={headerSlot} badges={badges}>
      <Outlet />
    </AppShell>
  );
}

/* ---------- Not found ---------- */

/** The client-side 404 for unknown `/network/*` paths. `inApp` drops the public page gutters. */
export function NotFoundPage({ inApp = false }: { inApp?: boolean }) {
  useMeta({ title: "Page not found" });
  return (
    <div className={inApp ? undefined : "shell section"}>
      <h1 className="t-display-md">Page not found</h1>
      <Empty
        title="There is nothing at this address."
        action={
          <Link to={inApp ? "/me" : "/"} className="btn btn-outline btn-sm">
            {inApp ? "Home" : "Network home"}
          </Link>
        }
      >
        The link may be out of date, or the page may have moved.
      </Empty>
    </div>
  );
}
