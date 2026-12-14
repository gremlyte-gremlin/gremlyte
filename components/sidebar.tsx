'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useApprovalsCount } from '@/lib/use-approvals-count';
import { isTypingTarget } from '@/lib/keys';

export const links = [
  { href: '/', label: 'Overview' },
  { href: '/work', label: 'Work' },
  { href: '/agents', label: 'Agents' },
  { href: '/approvals', label: 'Approvals', badge: true },
  { href: '/activity', label: 'Activity' },
  { href: '/infra', label: 'Infra' },
];

const adminLinks = [...links, { href: '/settings', label: 'Settings' }];
export const navigationLinks = (admin: boolean) => admin ? adminLinks : links;

export function ConsoleNav({ admin = false }: { admin?: boolean }) {
  const tabs = navigationLinks(admin);
  const pathname = usePathname();
  const router = useRouter();
  const pending = useApprovalsCount();
  const more = useRef<HTMLDetailsElement>(null);
  const primary = ['/', '/agents', '/approvals'];
  const isCurrent = (href: string) => pathname === href || (href !== '/' && pathname.startsWith(`${href}/`));
  const extra = tabs.filter(tab => !primary.includes(tab.href));

  useEffect(() => {
    if (more.current) more.current.open = false;
  }, [pathname]);

  useEffect(() => {
    const navigate = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
          isTypingTarget(event.target)) return;
      if (!/^[1-9]$/.test(event.key) || Number(event.key) > tabs.length) return;
      event.preventDefault();
      router.push(tabs[Number(event.key) - 1].href);
    };
    window.addEventListener('keydown', navigate);
    return () => window.removeEventListener('keydown', navigate);
  }, [router, tabs]);

  const tabLink = ({ href, label, badge }: typeof tabs[number], className = '') => {
    const shortcut = tabs.findIndex(tab => tab.href === href) + 1;
    return <Link key={href} href={href} aria-current={isCurrent(href) ? 'page' : undefined} aria-keyshortcuts={String(shortcut)}
      onClick={() => { if (more.current) more.current.open = false; }}
      className={`tui-tab flex min-h-11 min-w-11 items-center gap-1 border border-transparent px-2 text-xs text-ink-muted hover:bg-surface-raised hover:text-ink focus-visible:-outline-offset-2 md:min-h-0 md:gap-1.5 md:px-3 md:py-2 md:text-sm ${className}`}>
      <kbd className="hidden text-xs text-accent-text md:inline" aria-hidden="true">{shortcut}</kbd>
      {label}
      {badge && pending > 0 && <span className="bg-warn-soft px-1 text-xs text-warn" aria-label={`${pending} pending`}>{pending > 99 ? '99+' : pending}</span>}
    </Link>;
  };

  return <nav aria-label="Main navigation" className="flex flex-wrap items-start whitespace-nowrap">
    {tabs.map(tab => tabLink(tab, primary.includes(tab.href) ? '' : 'hidden md:flex'))}
    <details ref={more} className="relative md:hidden" onKeyDown={e => {
      if (e.key === 'Escape' && more.current?.open) {
        e.preventDefault();
        more.current.open = false;
        more.current.querySelector('summary')?.focus();
      }
    }}>
      <summary className={`flex min-h-11 min-w-11 cursor-pointer list-none items-center gap-1 px-2 text-xs ${extra.some(tab => isCurrent(tab.href)) ? 'text-accent-text' : 'text-ink-muted'}`}>
        More <span aria-hidden="true">▾</span>
      </summary>
      <div className="absolute end-0 z-20 min-w-36 border border-border bg-surface">
        {extra.map(tab => tabLink(tab))}
      </div>
    </details>
  </nav>;
}
