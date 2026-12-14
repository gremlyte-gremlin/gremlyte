'use client';

import { useEffect, useState } from 'react';
import { ConsoleNav, navigationLinks } from '@/components/sidebar';
import { AsciiMark, HeaderStars, KeyboardHelp } from '@/components/tui';
import type { Role } from '@/lib/auth';

interface Version {
  version: string;
  buildTime: string | null;
}

export function TopNav({ role }: { role?: Role }) {
  const [verified, setVerified] = useState<Role | null>(null);
  const [version, setVersion] = useState<Version | null>(null);

  useEffect(() => {
    if (!role) return;
    const controller = new AbortController();
    fetch('/api/me', { signal: controller.signal, cache: 'no-store' })
      .then(res => res.ok ? res.json() : null).then(me => setVerified(me?.role ?? 'viewer')).catch(() => {});
    fetch('/api/version', { signal: controller.signal }).then(res => res.json()).then(setVersion).catch(() => {});
    return () => controller.abort();
  }, [role]);

  return (
    <header>
      <div className="border-b border-border bg-surface">
        <div className="tui-width">
          <div className="relative isolate flex min-h-16 items-center gap-3 py-2 sm:min-h-[70px]">
            <HeaderStars />
            <span className="grid size-8 shrink-0 place-items-center bg-accent font-bold text-accent-ink" aria-hidden="true">&gt;_</span>
            <AsciiMark variant="wordmark" className="hidden sm:block" />
            <AsciiMark variant="compact" className="sm:hidden" />
            <span className="hidden text-sm text-ink-muted md:inline">/ shed a light on your gremlins</span>
            {version?.version && <span className="ml-auto border border-dashed border-border px-2 py-0.5 text-xs text-ink-muted"
              title={version.buildTime ? `Built ${version.buildTime}` : undefined}>v{version.version}</span>}
          </div>
          {role && <>
            <ConsoleNav admin={(verified ?? role) === 'admin'} />
            <KeyboardHelp destinations={navigationLinks((verified ?? role) === 'admin')} />
          </>}
        </div>
      </div>
    </header>
  );
}
