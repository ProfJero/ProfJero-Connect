import { useCallback } from 'react';
import type { PublicAnnouncement } from '@profjero/shared';
import { Announcements } from './Announcements';
import { useAuth } from '../lib/auth';
import { apiFetch } from '../lib/api';

/** Announcements for the admin site (signed-in admins only). */
export function AdminAnnouncements() {
  const { user } = useAuth();
  const load = useCallback(async (): Promise<PublicAnnouncement[]> => {
    return (await apiFetch<{ announcements: PublicAnnouncement[] }>('/admin/announcements/active')).announcements;
  }, []);
  if (!user) return null;
  return <Announcements load={load} signedIn prefix="pja" />;
}
