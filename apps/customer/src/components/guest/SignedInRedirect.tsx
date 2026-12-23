import type { ReactNode } from 'react';
import { Navigate, useLocation, useParams } from 'react-router-dom';
import { useAuth } from '../../lib/auth';

/**
 * Public results-checker pages, for signed-in customers, open the same page
 * inside their dashboard. Visitors (and search engines) keep the public one.
 * A texted order link that carries its private key (#k=…) stays public, so
 * a checker bought for someone else still opens.
 */
export function CheckersSignedInRedirect({ to, children }: { to: 'buy' | 'mine' | 'order'; children: ReactNode }) {
  const { isAuthenticated, isReady } = useAuth();
  const { search, hash } = useLocation();
  const { orderId = '' } = useParams();
  if (!isReady || !isAuthenticated) return <>{children}</>;
  if (to === 'order' && hash.includes('k=')) return <>{children}</>;
  const target =
    to === 'buy' ? `/services/checkers${search}`
    : to === 'mine' ? '/services/checkers/orders'
    : `/services/checkers/orders/${encodeURIComponent(orderId)}${search}`;
  return <Navigate to={target} replace />;
}
