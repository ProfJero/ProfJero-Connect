import type { ReactNode } from 'react';
import { PublicHeader } from '../guest/PublicHeader';
import { SiteFooter } from '../ui/SiteFooter';
import { LoginHero } from './LoginHero';
import { InstallBanner } from '../ui/InstallApp';

/** Sign in / Sign up: the public header, a blue message panel and the form. */
export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen flex flex-col bg-[#f5f7fb] dark:bg-slate-950 text-slate-800 dark:text-slate-100 antialiased">
      <PublicHeader />
      <main className="flex-1 w-full max-w-[1200px] mx-auto px-4 sm:px-6 py-6 sm:py-10">
        <div className="bg-white dark:bg-slate-900 rounded-3xl shadow-[0_30px_80px_-40px_rgba(10,42,107,.45)] overflow-hidden border border-slate-200/80 dark:border-slate-800 grid grid-cols-1 lg:grid-cols-12 lg:min-h-[680px]">
          <div className="hidden lg:block lg:col-span-6">
            <LoginHero />
          </div>
          <div className="lg:col-span-6 p-6 sm:p-10 lg:p-12 flex flex-col justify-center">
            <div className="w-full max-w-md mx-auto">{children}</div>
          </div>
        </div>
      </main>
      <SiteFooter />
      <InstallBanner />
    </div>
  );
}
