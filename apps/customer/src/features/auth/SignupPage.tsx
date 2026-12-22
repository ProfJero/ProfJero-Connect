import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../lib/auth';
import { AuthShell } from '../../components/auth/AuthShell';
import { SignupForm } from '../../components/auth/SignupForm';

export function SignupPage() {
  const { isAuthenticated, isReady, needsSetup, needsVerification } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (!isReady) return;
    if (isAuthenticated) navigate('/dashboard', { replace: true });
    else if (needsVerification) navigate('/verify-email', { replace: true });
    else if (needsSetup) navigate('/complete-setup', { replace: true });
  }, [isReady, isAuthenticated, needsSetup, needsVerification, navigate]);

  return (
    <AuthShell>
      <SignupForm />
    </AuthShell>
  );
}