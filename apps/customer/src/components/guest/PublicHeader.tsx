import { useEffect, useState } from 'react';
import { SeasonLogo, SeasonRibbon } from '../Season';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { LayoutDashboard, Menu, Moon, Sun, X } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { useTheme } from '../../lib/theme';
import { cn } from '../../lib/utils';
import { InstallAppButton } from '../ui/InstallApp';

/**
 * The public site's header, matching the static pages (/, /pricing,
 * /terms, /privacy: legal/siteShell.ts): deep-blue bar, the same links,
 * the theme switch and a gold "Create account". Used by the data shop and
 * the developer docs.
 */
export function PublicHeader({ extra }: { extra?: Array<{ to: string; label: string }> }) {
  const { isAuthenticated } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const { pathname } = useLocation();
  // Open "on this path": navigating closes the menu without an effect.
  const [openOnPath, setOpenOnPath] = useState<string | null>(null);
  const open = openOnPath === pathname;
  const setOpen = (v: boolean | ((o: boolean) => boolean)) =>
    setOpenOnPath((cur) => ((typeof v === 'function' ? v(cur === pathname) : v) ? pathname : null));
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpenOnPath(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const links: Array<{ to: string; label: string; static?: boolean }> = [
    { to: '/pricing', label: 'Pricing', static: true },
    { to: '/data', label: 'Buy data' },
    ...(extra ?? []),
    { to: '/developers', label: 'Developers' },
  ];
  const item = (active: boolean) =>
    cn('px-3 py-2 rounded-lg text-[15px] font-semibold transition', active ? 'bg-white/10 text-white' : 'text-[#dbe6ff] hover:text-white hover:bg-white/10');

  return (
    <>
    <SeasonRibbon />
    <header className="sticky top-0 z-40 bg-[#0a2a6b] dark:bg-[#06153a] text-white border-b border-white/10">
      <div className="max-w-[1200px] mx-auto px-4 sm:px-6 h-[68px] flex items-center gap-5">
        {/* The home page is a static page, so a plain link. */}
        <a href="/" className="flex items-center gap-2.5 font-extrabold text-[17px] tracking-tight whitespace-nowrap">
          <SeasonLogo>
            <img src="/logo-tile.webp" alt="" width={34} height={34} className="w-[34px] h-[34px] rounded-[9px] bg-white" />
          </SeasonLogo>
          ProfJero Connect
        </a>
        <nav aria-label="Main" className="hidden lg:flex items-center gap-1 ml-3">
          {links.map((l) =>
            l.static ? (
              <a key={l.to} href={l.to} className={item(false)}>{l.label}</a>
            ) : (
              <NavLink key={l.to} to={l.to} end className={({ isActive }) => item(isActive)}>{l.label}</NavLink>
            ),
          )}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <InstallAppButton className="hidden lg:inline-flex items-center gap-2 min-h-10 px-3.5 rounded-[10px] border border-white/25 bg-white/10 hover:bg-white/15 text-sm font-bold" />
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            className="w-11 h-11 inline-flex items-center justify-center rounded-[10px] border border-white/20 hover:bg-white/10"
          >
            {theme === 'dark' ? <Moon className="w-5 h-5" /> : <Sun className="w-5 h-5" />}
          </button>
          {isAuthenticated ? (
            <Link to="/dashboard" className="hidden lg:inline-flex items-center gap-2 min-h-10 px-4 rounded-[10px] bg-[#ffb703] hover:bg-[#ffc533] text-[#1b1400] text-[15px] font-bold">
              <LayoutDashboard className="w-4 h-4" /> Dashboard
            </Link>
          ) : (
            <>
              <Link to="/login" className={cn('hidden lg:inline-flex', item(false))}>Sign in</Link>
              <Link to="/signup" className="hidden lg:inline-flex items-center min-h-10 px-4 rounded-[10px] bg-[#ffb703] hover:bg-[#ffc533] text-[#1b1400] text-[15px] font-bold">Create account</Link>
            </>
          )}
          <button
            type="button"
            className="lg:hidden w-11 h-11 inline-flex items-center justify-center rounded-[10px] border border-white/20 hover:bg-white/10"
            aria-label="Menu"
            aria-expanded={open}
            aria-controls="public-menu"
            onClick={() => setOpen((o) => !o)}
          >
            {open ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>
      {open && (
        <nav id="public-menu" aria-label="Menu" className="lg:hidden absolute inset-x-0 top-[68px] bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border-b border-slate-200 dark:border-slate-800 shadow-xl px-4 pt-3 pb-5 grid gap-1">
          {links.map((l) =>
            l.static ? (
              <a key={l.to} href={l.to} className="px-3 py-3.5 rounded-lg text-[17px] font-semibold hover:bg-blue-50 dark:hover:bg-slate-800">{l.label}</a>
            ) : (
              <Link key={l.to} to={l.to} className="px-3 py-3.5 rounded-lg text-[17px] font-semibold hover:bg-blue-50 dark:hover:bg-slate-800">{l.label}</Link>
            ),
          )}
          <InstallAppButton label="Install the app" className="mt-2 inline-flex justify-center items-center gap-2 min-h-12 rounded-xl bg-blue-50 dark:bg-slate-800 text-[#0b3d91] dark:text-blue-200 font-bold" />
          {isAuthenticated ? (
            <Link to="/dashboard" className="mt-2 inline-flex justify-center items-center min-h-12 rounded-xl bg-[#1764e0] text-white font-bold">Dashboard</Link>
          ) : (
            <>
              <Link to="/login" className="px-3 py-3.5 rounded-lg text-[17px] font-semibold hover:bg-blue-50 dark:hover:bg-slate-800">Sign in</Link>
              <Link to="/signup" className="mt-2 inline-flex justify-center items-center min-h-12 rounded-xl bg-[#1764e0] text-white font-bold">Create free account</Link>
            </>
          )}
        </nav>
      )}
    </header>
    </>
  );
}
