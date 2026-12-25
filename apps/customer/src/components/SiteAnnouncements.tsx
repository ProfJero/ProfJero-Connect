import { useCallback } from 'react';
import type { PublicAnnouncement } from '@profjero/shared';
import { Announcements } from './Announcements';
import { useAuth } from '../lib/auth';
import { PUBLIC_API_URL } from '../lib/config';

/** Announcements for the customer app (signed in or not). */
export function SiteAnnouncements() {
  const { user } = useAuth();
  const load = useCallback(async (): Promise<PublicAnnouncement[]> => {
    if (!PUBLIC_API_URL) return [];
    const r = await fetch(`${PUBLIC_API_URL}/public/announcements`);
    if (!r.ok) return [];
    return ((await r.json()) as { announcements?: PublicAnnouncement[] }).announcements ?? [];
  }, []);
  return <Announcements load={load} signedIn={!!user} prefix="pjc" />;
}
