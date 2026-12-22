import { useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../lib/auth';
import { AuthShell } from '../../components/auth/AuthShell';
import { LoginForm } from '../../components/auth/LoginForm';

interface LocationState {
  from?: { pathname?: string };
}

export function LoginPage() {
  const { isAuthenticated, isReady, needsSetup, needsVerification } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as LocationState)?.from;
  // Keep the query too (e.g. /wallet/add-funds?package=… from the home page).
  const redirectTo = from?.pathname ? from.pathname + ((from as { search?: string }).search ?? '') : '/dashboard';

  useEffect(() => {
    if (!isReady) return;

    // User authenticated with Firebase but has no customer doc.
    // Send them to the recovery form. This is the same destination
    // ProtectedRoute would pick, but reachable directly from /login.
    if (needsVerification) {
      navigate('/verify-email', { replace: true });
      return;
    }
    if (needsSetup) {
      navigate('/complete-setup', { replace: true });
      return;
    }

    // Fully authenticated and profiled — go to the intended page.
    if (isAuthenticated) {
      navigate(redirectTo, { replace: true });
    }
  }, [isReady, isAuthenticated, needsSetup, needsVerification, navigate, redirectTo]);

  return (
    <AuthShell>
      <LoginForm />
    </AuthShell>
  );
}