import { Navigate, useLocation } from 'react-router-dom';

/** Redirect an old address to its new one, keeping ?query and #hash (old links and bookmarks keep working). */
export function RedirectKeepQuery({ to }: { to: string }) {
  const { search, hash } = useLocation();
  return <Navigate to={`${to}${search}${hash}`} replace />;
}
