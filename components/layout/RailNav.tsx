'use client';

// Desktop header menu that shrinks to icons ("rail"):
// - scrolling down shrinks it, back at the top it opens again; the arrow button does it by hand
// - names leave at once and come back one by one, left to right (CSS in globals.css: .rail-nav)
// Phones keep the ☰ menu in Header.tsx.

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ChevronLeft, LayoutGrid, ShoppingBag, Sparkles, Store } from 'lucide-react';
import { TOOLS_REGISTRY } from '@/config/tools';
import { TOOL_ICONS } from '@/config/tool-icons';
import { cn } from '@/lib/utils';

const RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary';
// the orange background is one sliding layer (.rail-pill), so items only change their text colour
const IDLE = 'text-muted-foreground';

// every live tool except the Generator (it has its own button)
export const MENU_TOOLS = TOOLS_REGISTRY.filter(
  (t): t is typeof t & { href: string } => t.status === 'live' && !!t.href && t.id !== 'generator'
);

export function RailNav({
  pathname,
  isVendor,
  isGenerator,
  isTools,
}: {
  pathname: string;
  isVendor: boolean;
  isGenerator: boolean;
  isTools: boolean;
}) {
  const navRef = useRef<HTMLElement>(null);
  const [rail, setRail] = useState(false);
  // set when the arrow button was pressed: it wins over scrolling until the page is back at the top
  const pinned = useRef<boolean | null>(null);
  const marketplace = process.env.NEXT_PUBLIC_MARKETPLACE_ENABLED === 'true';

  // How much fits next to the logo and the buttons:
  // 'full' = every name, 'compact' = every name but the coffee button shows only its cup,
  // 'icons' = icons only (names show on hover), for screens that are too narrow
  const [fit, setFit] = useState<'full' | 'compact' | 'icons'>('full');

  // Measure the real open and small widths, so the springy width change ends exactly at the content
  const measure = useCallback(() => {
    const nav = navRef.current;
    if (!nav) return;
    const wasRail = nav.classList.contains('is-rail');
    const wasCompact = nav.classList.contains('is-compact');
    const wasForced = nav.classList.contains('is-forced');
    nav.classList.add('measuring');
    nav.style.width = 'max-content';
    nav.style.maxWidth = 'none';
    nav.classList.remove('is-rail', 'is-compact', 'is-forced');
    const open = Math.ceil(nav.getBoundingClientRect().width);
    nav.classList.add('is-compact');
    const compact = Math.ceil(nav.getBoundingClientRect().width);
    nav.classList.remove('is-compact');
    // free space = the middle column of the header (between the logo and the buttons)
    const parent = nav.parentElement;
    const before = nav.previousElementSibling as HTMLElement | null;
    const after = nav.nextElementSibling as HTMLElement | null;
    let level: 'full' | 'compact' | 'icons' = 'full';
    if (parent && before && after) {
      const gap = parseFloat(getComputedStyle(parent).columnGap) || 0;
      const free = parent.getBoundingClientRect().width - before.getBoundingClientRect().width - after.getBoundingClientRect().width - gap * 2;
      level = open <= free ? 'full' : compact <= free ? 'compact' : 'icons';
    }
    nav.classList.add('is-rail');
    if (level === 'icons') nav.classList.add('is-forced');
    const small = Math.ceil(nav.getBoundingClientRect().width);
    nav.style.width = '';
    nav.style.maxWidth = '';
    nav.classList.toggle('is-rail', wasRail);
    nav.classList.toggle('is-compact', wasCompact);
    nav.classList.toggle('is-forced', wasForced);
    nav.style.setProperty('--open-w', (level === 'compact' ? compact : open) + 'px');
    nav.style.setProperty('--rail-w', small + 'px');
    void nav.offsetWidth;
    nav.classList.remove('measuring');
    setFit(level);
  }, []);

  useLayoutEffect(() => {
    measure();
  }, [measure, isVendor, marketplace]);

  useEffect(() => {
    let cancelled = false;
    document.fonts?.ready.then(() => {
      if (!cancelled) measure();
    });
    const onResize = () => measure();
    const onScroll = () => {
      if (window.scrollY < 40) {
        pinned.current = null;
        setRail(false);
      } else if (pinned.current === null) {
        setRail(true);
      }
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      cancelled = true;
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll);
    };
  }, [measure]);

  // ===== Sliding highlight: the front edge moves first, the back edge catches up =====
  const pillRef = useRef<HTMLSpanElement>(null);
  const edges = useRef({ l: 0, t: 0, r: 0, b: 0 });
  const tweens = useRef<Record<string, symbol>>({});
  const lit = useRef<HTMLElement | null>(null);

  const paint = useCallback(() => {
    const e = edges.current;
    if (pillRef.current) pillRef.current.style.clipPath = 'inset(' + e.t + 'px ' + e.r + 'px ' + e.b + 'px ' + e.l + 'px round 999px)';
  }, []);

  const slideTo = useCallback(
    (el: HTMLElement | null, instant = false) => {
      const nav = navRef.current;
      if (!nav || !el) return;
      const to = {
        l: el.offsetLeft,
        t: el.offsetTop,
        r: nav.clientWidth - (el.offsetLeft + el.offsetWidth),
        b: nav.clientHeight - (el.offsetTop + el.offsetHeight),
      };
      if (lit.current && lit.current !== el) lit.current.classList.remove('lit');
      lit.current = el;
      el.classList.add('lit');
      nav.classList.add('pill-ready'); // the sliding layer now shows the current item
      const st = edges.current;
      if (instant || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        Object.assign(st, to);
        tweens.current = {};
        paint();
        return;
      }
      const ease = (x: number) => 1 - (1 - x) * (1 - x);
      const tween = (key: 'l' | 't' | 'r' | 'b', target: number, seconds: number) => {
        const from = st[key];
        const start = performance.now();
        const id = Symbol(key);
        tweens.current[key] = id;
        const step = (now: number) => {
          if (tweens.current[key] !== id) return;
          const k = Math.min(1, (now - start) / (seconds * 1000));
          st[key] = from + (target - from) * ease(k);
          paint();
          if (k < 1) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      };
      const forward = to.l > st.l; // moving right: the right edge leads
      const [lead, trail] = forward ? (['r', 'l'] as const) : (['l', 'r'] as const);
      tween(lead, to[lead], 0.36);
      tween(trail, to[trail], 0.55);
      tween('t', to.t, 0.36);
      tween('b', to.b, 0.36);
    },
    [paint]
  );

  const current = useCallback(() => navRef.current?.querySelector<HTMLElement>('.rail-item.is-current') ?? null, []);

  // the page changed: slide to the new current item (or hide the highlight when no item matches)
  useEffect(() => {
    const el = current();
    if (el) slideTo(el, edges.current.l === 0 && edges.current.r === 0);
    else if (pillRef.current) {
      lit.current?.classList.remove('lit');
      lit.current = null;
      pillRef.current.style.clipPath = 'inset(0 100% 0 0 round 999px)';
    }
  }, [pathname, isVendor, slideTo, current]);

  // keep the highlight on its item while the menu changes width
  useEffect(() => {
    const end = performance.now() + 900;
    let raf = 0;
    const loop = (now: number) => {
      slideTo(lit.current ?? current(), true);
      if (now < end) raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [rail, fit, slideTo, current]);

  const onEnter = (e: React.SyntheticEvent<HTMLElement>) => {
    const target = (e.target as HTMLElement).closest<HTMLElement>('.rail-item');
    if (target) slideTo(target);
  };
  const onLeave = () => {
    const el = current();
    if (el) slideTo(el);
    else if (pillRef.current) {
      lit.current?.classList.remove('lit');
      lit.current = null;
      pillRef.current.style.clipPath = 'inset(0 100% 0 0 round 999px)';
    }
  };

  const toggle = () => {
    const next = !rail;
    pinned.current = next;
    setRail(next);
  };

  // each label gets its turn (--i), so they come back left to right
  let i = 0;
  const label = (text: string, optional = false) => (
    <span className={cn('rail-label fade', optional && 'rail-optional')} style={{ '--i': i++ } as React.CSSProperties}>
      {text}
    </span>
  );
  const item = (active: boolean) => cn('rail-item pop-10', RING, IDLE, active && 'is-current');

  return (
    <nav
      ref={navRef}
      aria-label="Main menu"
      className={cn('rail-nav hidden xl:flex justify-self-center', (rail || fit === 'icons') && 'is-rail', fit === 'compact' && 'is-compact', fit === 'icons' && 'is-forced')}
      onMouseOver={onEnter}
      onFocus={onEnter}
      onMouseLeave={onLeave}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onLeave();
      }}
    >
      <span ref={pillRef} className="rail-pill" aria-hidden="true" />
      <Link href="/generator" title="Generator" className={item(isGenerator)} aria-current={isGenerator ? 'page' : undefined}>
        <Sparkles className="rail-ico h-[18px] w-[18px] shrink-0" />
        {label('Generator')}
      </Link>

      {marketplace && (
        <Link
          href="/marketplace"
          title="Marketplace"
          className={item(pathname.startsWith('/marketplace') && !pathname.startsWith('/marketplace/vendor'))}
        >
          <ShoppingBag className="rail-ico h-[18px] w-[18px] shrink-0" />
          {label('Marketplace')}
        </Link>
      )}

      {isVendor && (
        <Link href="/marketplace/vendor" title="My vendor page" className={item(pathname.startsWith('/marketplace/vendor'))}>
          <Store className="rail-ico h-[18px] w-[18px] shrink-0" />
          {label('My vendor page')}
        </Link>
      )}

      {/* every tool has its own button (short names) */}
      {MENU_TOOLS.map((t) => {
        const Icon = TOOL_ICONS[t.iconName] ?? LayoutGrid;
        const here = pathname === t.href || pathname.startsWith(t.href + '/');
        return (
          <Link key={t.id} href={t.href} title={t.name} className={item(here)} aria-current={here ? 'page' : undefined}>
            <Icon className="rail-ico h-[18px] w-[18px] shrink-0" />
            {label(t.navLabel ?? t.name)}
          </Link>
        );
      })}

      {/* the tools page (all tools, coming soon ones too): icon only */}
      <Link
        href="/tools"
        title="See all tools"
        aria-label="See all tools"
        className={item(pathname === '/tools')}
        aria-current={pathname === '/tools' ? 'page' : undefined}
      >
        <LayoutGrid className="h-[18px] w-[18px] shrink-0" />
      </Link>

      <button
        type="button"
        onClick={() => window.dispatchEvent(new Event('open-coffee-dialog'))}
        title="Buy me coffee"
        aria-label="Buy me coffee"
        className={cn('rail-item pop-10 bg-amber-400 text-black hover:bg-amber-300', RING)}
        data-keep-colour
      >
        <span className="w-[18px] text-center shrink-0" aria-hidden="true">
          ☕
        </span>
        {label('Buy me coffee', true)}
      </button>

      <button
        type="button"
        onClick={toggle}
        title={rail ? 'Open menu' : 'Shrink menu'}
        aria-label={rail ? 'Open menu' : 'Shrink menu'}
        aria-expanded={!rail}
        className={cn('rail-item rail-toggle', RING)}
        data-keep-colour
      >
        <ChevronLeft className="h-[18px] w-[18px] shrink-0" />
      </button>
    </nav>
  );
}
