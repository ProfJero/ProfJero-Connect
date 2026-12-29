/**
 * One colour system for the admin.
 * Status: green = active/delivered, amber = pending/low, red = failed/paused,
 * blue = info, slate = off/ended. Services each have their own accent.
 * Every text/background pair here is at least 4.5:1.
 */
export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'off' | 'sms' | 'data' | 'checkers' | 'airtime' | 'violet';

export const TONE: Record<Tone, { tile: string; label: string; icon: string; chip: string; dot: string; bar: string }> = {
  ok: { tile: 'bg-emerald-50 border-emerald-200', label: 'text-emerald-800', icon: 'bg-emerald-100 text-emerald-700', chip: 'bg-emerald-100 text-emerald-900', dot: 'bg-emerald-500', bar: 'bg-emerald-600' },
  warn: { tile: 'bg-amber-50 border-amber-200', label: 'text-amber-900', icon: 'bg-amber-100 text-amber-800', chip: 'bg-amber-100 text-amber-900', dot: 'bg-amber-500', bar: 'bg-amber-500' },
  bad: { tile: 'bg-rose-50 border-rose-200', label: 'text-rose-800', icon: 'bg-rose-100 text-rose-700', chip: 'bg-rose-100 text-rose-900', dot: 'bg-rose-500', bar: 'bg-rose-600' },
  info: { tile: 'bg-blue-50 border-blue-200', label: 'text-blue-800', icon: 'bg-blue-100 text-blue-700', chip: 'bg-blue-100 text-blue-900', dot: 'bg-blue-500', bar: 'bg-blue-600' },
  off: { tile: 'bg-slate-50 border-slate-200', label: 'text-slate-700', icon: 'bg-slate-100 text-slate-600', chip: 'bg-slate-100 text-slate-800', dot: 'bg-slate-400', bar: 'bg-slate-400' },
  sms: { tile: 'bg-blue-50 border-blue-200', label: 'text-blue-800', icon: 'bg-blue-100 text-blue-700', chip: 'bg-blue-100 text-blue-900', dot: 'bg-blue-600', bar: 'bg-blue-600' },
  data: { tile: 'bg-orange-50 border-orange-200', label: 'text-orange-800', icon: 'bg-orange-100 text-orange-700', chip: 'bg-orange-100 text-orange-900', dot: 'bg-orange-500', bar: 'bg-orange-500' },
  checkers: { tile: 'bg-teal-50 border-teal-200', label: 'text-teal-800', icon: 'bg-teal-100 text-teal-700', chip: 'bg-teal-100 text-teal-900', dot: 'bg-teal-600', bar: 'bg-teal-600' },
  airtime: { tile: 'bg-fuchsia-50 border-fuchsia-200', label: 'text-fuchsia-800', icon: 'bg-fuchsia-100 text-fuchsia-700', chip: 'bg-fuchsia-100 text-fuchsia-900', dot: 'bg-fuchsia-500', bar: 'bg-fuchsia-600' },
  violet: { tile: 'bg-violet-50 border-violet-200', label: 'text-violet-800', icon: 'bg-violet-100 text-violet-700', chip: 'bg-violet-100 text-violet-900', dot: 'bg-violet-500', bar: 'bg-violet-600' },
};
