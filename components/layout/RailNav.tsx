'use client';

// Desktop header menu that shrinks to icons ("rail"):
// - scrolling down shrinks it, back at the top it opens again; the arrow button does it by hand
// - names leave at once and come back one by one, left to right (CSS in globals.css: .rail-nav)
// Phones keep the ☰ menu in Header.tsx.

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { BarChart3, ChevronDown, ChevronLeft, LayoutGrid, ShoppingBag, Sparkles, Store, Wand2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

const RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary';
const ACTIVE = 'bg-primary text-primary-foreground shadow-md shadow-primary/25';
const IDLE = 'text-muted-foreground hover:text-foreground hover:bg-accent';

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

  // Measure the real open and small widths, so the springy width change ends exactly at the content
  const measure = useCallback(() => {
    const nav = navRef.current;
    if (!nav) return;
    const wasRail = nav.classList.contains('is-rail');
    nav.classList.add('measuring');
    nav.style.width = 'max-content';
    nav.style.maxWidth = 'none';
    nav.classList.remove('is-rail');
    const open = Math.ceil(nav.getBoundingClientRect().width);
    nav.classList.add('is-rail');
    const small = Math.ceil(nav.getBoundingClientRect().width);
    nav.style.width = '';
    nav.style.maxWidth = '';
    nav.classList.toggle('is-rail', wasRail);
    nav.style.setProperty('--open-w', open + 'px');
    nav.style.setProperty('--rail-w', small + 'px');
    void nav.offsetWidth;
    nav.classList.remove('measuring');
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

  const toggle = () => {
    const next = !rail;
    pinned.current = next;
    setRail(next);
  };

  // each label gets its turn (--i), so they come back left to right
  let i = 0;
  const label = (text: string) => (
    <span className="rail-label fade" style={{ '--i': i++ } as React.CSSProperties}>
      {text}
    </span>
  );
  const item = (active: boolean) => cn('rail-item pop-10', RING, active ? ACTIVE : IDLE);

  return (
    <nav ref={navRef} aria-label="Main menu" className={cn('rail-nav hidden xl:flex ml-4', rail && 'is-rail')}>
      <Link href="/generator" title="Generator" className={item(isGenerator)}>
        <Sparkles className="h-[18px] w-[18px] shrink-0" />
        {label('Generator')}
      </Link>

      {marketplace && (
        <Link
          href="/marketplace"
          title="Marketplace"
          className={item(pathname.startsWith('/marketplace') && !pathname.startsWith('/marketplace/vendor'))}
        >
          <ShoppingBag className="h-[18px] w-[18px] shrink-0" />
          {label('Marketplace')}
        </Link>
      )}

      {isVendor && (
        <Link href="/marketplace/vendor" title="My vendor page" className={item(pathname.startsWith('/marketplace/vendor'))}>
          <Store className="h-[18px] w-[18px] shrink-0" />
          {label('My vendor page')}
        </Link>
      )}

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" title="All Tools" className={item(isTools)}>
            <LayoutGrid className="h-[18px] w-[18px] shrink-0" />
            {label('All Tools')}
            <ChevronDown className="rail-chevron fade h-3.5 w-3.5 shrink-0" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          sideOffset={8}
          className="w-72 p-2 rounded-2xl shadow-xl border border-border/60 bg-card z-50 uppercase tracking-wider"
        >
          <DropdownMenuItem asChild className="p-2.5 rounded-xl cursor-pointer focus:bg-accent transition-colors">
            <Link href="/tools/background-remover" className="flex items-center gap-2.5 w-full text-xs font-semibold text-foreground">
              <Wand2 className="h-4 w-4 text-primary" />
              <span>Background Remover</span>
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled
            className="p-2.5 rounded-xl flex items-center justify-between gap-2 text-xs font-semibold text-muted-foreground"
          >
            <span className="flex items-center gap-2.5 whitespace-nowrap">
              <BarChart3 className="h-4 w-4" />
              <span>Adobe Analytics</span>
            </span>
            <span className="text-[9px] bg-muted text-muted-foreground px-1.5 py-0.5 rounded-md font-medium">Coming soon</span>
          </DropdownMenuItem>
          <DropdownMenuSeparator className="my-1 border-border/40" />
          <DropdownMenuItem asChild className="p-2.5 rounded-xl cursor-pointer focus:bg-accent transition-colors">
            <Link href="/tools" className="flex items-center gap-2.5 w-full text-xs font-semibold text-foreground">
              <LayoutGrid className="h-4 w-4 text-primary" />
              <span>See all tools</span>
            </Link>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <button
        type="button"
        onClick={() => window.dispatchEvent(new Event('open-coffee-dialog'))}
        title="Buy me coffee"
        aria-label="Buy me coffee"
        className={cn('rail-item pop-10 bg-amber-400 text-black hover:bg-amber-300', RING)}
      >
        <span className="w-[18px] text-center shrink-0" aria-hidden="true">
          ☕
        </span>
        {label('Buy me coffee')}
      </button>

      <button
        type="button"
        onClick={toggle}
        title={rail ? 'Open menu' : 'Shrink menu'}
        aria-label={rail ? 'Open menu' : 'Shrink menu'}
        aria-expanded={!rail}
        className={cn('rail-item rail-toggle', RING)}
      >
        <ChevronLeft className="h-[18px] w-[18px] shrink-0" />
      </button>
    </nav>
  );
}
