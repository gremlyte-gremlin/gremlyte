import type { Metadata } from 'next';
import './globals.css';
import { ActionLink, Btn, ThemePicker } from '@/components/tui';
import { THEME_BOOT } from '@/lib/themes';
import { TopNav } from '@/components/top-nav';
import { AccessProvider } from '@/components/access';
import { currentUser } from '@/lib/session';

export const metadata: Metadata = {
  title: { default: 'Gremlyte', template: '%s | Gremlyte' },
  description: 'Gremlyte: shed a light on your gremlins. One dashboard for a mixed fleet of AI agents.',
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const user = await currentUser();
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
      </head>
      <body className="flex min-h-screen flex-col bg-bg text-ink">
        <a href="#main-content" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:bg-surface focus:p-2">Skip to content</a>
        <TopNav role={user?.role} />
        <main id="main-content" tabIndex={-1} className="tui-width tui-main min-w-0 flex-1 py-5 sm:py-7">
          <AccessProvider role={user?.role ?? null}>{children}</AccessProvider>
        </main>
        <div className="tui-width">
          <footer className="flex flex-wrap justify-between gap-x-5 gap-y-1.5 border-t border-border py-3 text-xs text-ink-muted">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
              <ThemePicker />
              {user && <>
                <ActionLink href="/account">{user.username} ({user.role})</ActionLink>
                <form method="post" action="/api/auth/logout"><Btn type="submit" touch>Sign out</Btn></form>
              </>}
            </div>
          </footer>
        </div>
      </body>
    </html>
  );
}
