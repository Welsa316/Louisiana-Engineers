import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Menu, X } from "lucide-react";
import type { SessionUser } from "@shared/types/auth";
import { Wordmark } from "./Logo";
import { hrefFrom, isSectionLink, navigation } from "../content/site";
import { isAdminOnly } from "../network/lib/admin-only";

/** The network account as `/api/auth/me` reports it; `undefined` while it loads. */
type NetworkAccount = Pick<SessionUser, "kind" | "isAdmin" | "hasDeletionScheduled"> | null;

/**
 * Whether someone is signed in to the MEST Network, so the main site offers
 * their dashboard instead of "Join". Any failure reads as signed out.
 */
function useNetworkAccount(): NetworkAccount | undefined {
  const [account, setAccount] = useState<NetworkAccount | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/auth/me", { credentials: "same-origin", headers: { Accept: "application/json" }, signal: controller.signal })
      .then((res) => (res.ok ? (res.json() as Promise<{ user?: NetworkAccount }>) : { user: null }))
      .then((body) => setAccount(body.user ?? null))
      .catch(() => {
        if (!controller.signal.aborted) setAccount(null);
      });
    return () => controller.abort();
  }, []);
  return account;
}

/** Where a signed-in person's account link leads, and what it says. */
function accountLink(account: NonNullable<NetworkAccount>): { href: string; label: string } {
  if (account.hasDeletionScheduled) return { href: "/network/scheduled-for-deletion", label: "Your account" };
  if (isAdminOnly(account)) return { href: "/network/admin", label: "Administration" };
  if (account.kind === null) return { href: "/network/onboarding", label: "Finish signing up" };
  return { href: "/network/me", label: "My dashboard" };
}

export function Header() {
  const account = useNetworkAccount();
  const signedIn = account ? accountLink(account) : null;
  const [solid, setSolid] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [current, setCurrent] = useState<string | null>(null);
  const menu = useRef<HTMLDialogElement>(null);
  const pathname = window.location.pathname;
  const toggle = useRef<HTMLButtonElement>(null);

  // Solid once the hero has scrolled past the header line. A page with no
  // hero (the contact page) has nothing to sit over, so it is solid at once.
  useEffect(() => {
    const hero = document.getElementById("hero");
    if (!hero) {
      setSolid(true);
      return;
    }
    const headerHeight = () =>
      parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--header-h")) * 16 || 80;
    const observer = new IntersectionObserver(
      ([entry]) => setSolid(!entry.isIntersecting),
      { rootMargin: `-${headerHeight()}px 0px 0px 0px`, threshold: 0 },
    );
    observer.observe(hero);
    return () => observer.disconnect();
  }, []);

  // Hide while scrolling down, return while scrolling up.
  useEffect(() => {
    let last = window.scrollY;
    let ticking = false;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        const y = window.scrollY;
        const delta = y - last;
        if (y < 120) setHidden(false);
        else if (delta > 6) setHidden(true);
        else if (delta < -6) setHidden(false);
        last = y;
        ticking = false;
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // Track the section in view for aria-current. Only `#` links name a
  // section; a page link such as the directory is not a selector at all.
  useEffect(() => {
    const sections = navigation
      .filter((item) => isSectionLink(item.href))
      .map((item) => document.querySelector<HTMLElement>(item.href))
      .filter((el): el is HTMLElement => Boolean(el));
    if (!sections.length) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        if (visible) setCurrent(`#${visible.target.id}`);
      },
      { rootMargin: "-40% 0px -50% 0px", threshold: [0, 0.2, 0.5] },
    );
    sections.forEach((s) => observer.observe(s));
    return () => observer.disconnect();
  }, []);

  const openMenu = () => menu.current?.showModal();
  const closeMenu = () => menu.current?.close();

  return (
    <>
      <header
        className={`header ${solid ? "is-solid" : ""} ${hidden ? "is-hidden" : ""}`}
        data-header
      >
        <div className="shell header-inner">
          <Wordmark href={pathname === "/" ? "#top" : "/"} />
          <nav aria-label="Primary" className="nav-links">
            {navigation.map((item) => (
              <a
                key={item.href}
                className="nav-link"
                href={hrefFrom(pathname, item.href)}
                aria-current={
                  isSectionLink(item.href)
                    ? current === item.href && pathname === "/"
                      ? "true"
                      : undefined
                    : pathname === item.href
                      ? "page"
                      : undefined
                }
              >
                {item.label}
              </a>
            ))}
          </nav>
          <div className="flex items-center gap-3 md:gap-5">
            {signedIn ? (
              <a className="btn btn-outline" href={signedIn.href}>
                {signedIn.label}
                <ArrowUpRight size={15} aria-hidden="true" />
              </a>
            ) : (
              <>
                <a className="nav-link header-signin" href="/network/signin">
                  Sign in
                </a>
                <a className="btn btn-outline" href="/network/join">
                  Join the network
                  <ArrowUpRight size={15} aria-hidden="true" />
                </a>
              </>
            )}
            <button
              ref={toggle}
              className="menu-toggle"
              aria-label="Open menu"
              aria-haspopup="dialog"
              onClick={openMenu}
            >
              <Menu size={22} aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>

      <dialog
        ref={menu}
        className="menu"
        aria-labelledby="menu-title"
        onClose={() => toggle.current?.focus()}
      >
        <div className="menu-inner">
          <div className="menu-top">
            <span id="menu-title" className="t-label">
              Menu
            </span>
            <button
              className="menu-toggle"
              aria-label="Close menu"
              onClick={closeMenu}
              autoFocus
            >
              <X size={22} aria-hidden="true" />
            </button>
          </div>
          <nav aria-label="Primary, mobile">
            <ul className="menu-list">
              {navigation.map((item, i) => (
                <li key={item.href}>
                  <a
                    href={hrefFrom(pathname, item.href)}
                    onClick={closeMenu}
                    aria-current={!isSectionLink(item.href) && pathname === item.href ? "page" : undefined}
                  >
                    <span className="num">0{i + 1}</span>
                    {item.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
          <div className="menu-foot">
            {signedIn ? (
              <a className="btn btn-light" href={signedIn.href} onClick={closeMenu}>
                {signedIn.label}
                <ArrowUpRight size={16} aria-hidden="true" />
              </a>
            ) : (
              <>
                <a className="btn btn-light" href="/network/join" onClick={closeMenu}>
                  Join the network
                  <ArrowUpRight size={16} aria-hidden="true" />
                </a>
                <a className="menu-signin" href="/network/signin" onClick={closeMenu}>
                  Already a member? Sign in
                </a>
              </>
            )}
            <p className="t-small" style={{ opacity: 0.6 }}>
              Muslim Engineers in Science &amp; Tech
            </p>
          </div>
        </div>
      </dialog>
    </>
  );
}
