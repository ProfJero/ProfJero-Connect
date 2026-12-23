import { PublicHeader } from './PublicHeader';
import { SiteFooter } from '../ui/SiteFooter';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { InstallBanner } from '../ui/InstallApp';

/**
 * Shell for the no-account data shop (/data, /data/track, /data/orders/:id).
 * Same look as the app, without the sidebar: logo, Buy data, Track order,
 * and Sign in (or Dashboard when signed in).
 */
export function GuestLayout() {
  const checkers = useLocation().pathname.startsWith('/checkers');
  return (
    <div className="min-h-screen flex flex-col bg-[#f5f7fb] dark:bg-slate-950 text-slate-800 dark:text-slate-100 antialiased font-sans">
      <PublicHeader extra={checkers ? [{ to: '/checkers', label: 'Checkers' }, { to: '/checkers/track', label: 'Find my checker' }] : [{ to: '/data/track', label: 'Track order' }]} />
      <div className="flex-1 flex flex-col">
        <Outlet />
      </div>
      <footer className="border-t border-slate-200/80 dark:border-slate-800 py-5 text-center text-[11px] text-slate-500 dark:text-slate-400">
        No account needed to buy {checkers ? 'a results checker' : 'data'}.{' '}
        <Link to="/signup" className="font-semibold text-[#1764e0] dark:text-blue-400 hover:underline">Create a free account</Link>
        {' '}for bulk SMS, saved contacts and order history.
      </footer>
      <SiteFooter />
      <InstallBanner />
    </div>
  );
}
