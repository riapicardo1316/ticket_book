import {
  BrowserRouter,
  Routes,
  Route,
  useNavigate,
  useSearchParams,
} from 'react-router-dom';
import { useEffect } from 'react';
import { useOnboarding } from './hooks/useOnboarding';
import GoogleSignIn from './screens/GoogleSignIn';
import PickMessenger from './screens/PickMessenger';
import ConnectWhatsApp from './screens/ConnectWhatsApp';
import ConnectTelegram from './screens/ConnectTelegram';
import PickGroup from './screens/PickGroup';
import Complete from './screens/Complete';

function OAuthCallback({
  onSuccess,
  onError,
}: {
  onSuccess: (sessionToken: string) => void;
  onError: (msg: string) => void;
}) {
  const [params] = useSearchParams();
  const navigate = useNavigate();

  useEffect(() => {
    const code = params.get('code');
    if (!code) {
      onError('No authorization code received');
      navigate('/');
      return;
    }

    // Prevent double exchange — StrictMode remounts with a new ref,
    // so we use sessionStorage keyed by the actual code
    const key = `oauth_exchanged_${code}`;
    if (sessionStorage.getItem(key)) {
      navigate('/');
      return;
    }
    sessionStorage.setItem(key, '1');

    fetch(`/api/auth/google/callback?code=${encodeURIComponent(code)}`)
      .then((res) => res.json())
      .then((data) => {
        if (data.success && data.sessionToken) {
          onSuccess(data.sessionToken);
        } else {
          onError(data.error || 'OAuth failed');
        }
        navigate('/');
      })
      .catch(() => {
        onError('Failed to complete Google sign-in');
        navigate('/');
      });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div
      style={{
        color: 'var(--text-secondary)',
        textAlign: 'center',
        marginTop: '40vh',
      }}
    >
      Completing sign-in...
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter basename="/synthclaw">
      <AppRoutes />
    </BrowserRouter>
  );
}

function AppRoutes() {
  const state = useOnboarding();

  return (
    <Routes>
      <Route
        path="/callback"
        element={
          <OAuthCallback
            onSuccess={state.setGoogleConnected}
            onError={state.setError}
          />
        }
      />
      <Route path="/*" element={<OnboardingFlow {...state} />} />
    </Routes>
  );
}

function OnboardingFlow(props: ReturnType<typeof useOnboarding>) {
  const {
    step,
    messenger,
    googleConnected,
    groups,
    error,
    loading,
    setGoogleConnected,
    setMessenger,
    setMessengerConnected,
    setGroups,
    setComplete,
    setError,
    resetAll,
  } = props;

  if (loading) {
    return (
      <div
        style={{
          color: 'var(--text-secondary)',
          textAlign: 'center',
          marginTop: '40vh',
          fontFamily: 'Orbitron',
        }}
      >
        Loading...
      </div>
    );
  }

  switch (step) {
    case 1:
      return (
        <GoogleSignIn
          onConnected={setGoogleConnected}
          alreadyConnected={googleConnected}
          error={error}
          onError={setError}
        />
      );
    case 2:
      return (
        <PickMessenger
          onSelected={setMessenger}
          error={error}
          onError={setError}
        />
      );
    case 3:
      if (messenger === 'telegram') {
        return (
          <ConnectTelegram
            onConnected={setMessengerConnected}
            error={error}
            onError={setError}
          />
        );
      }
      return (
        <ConnectWhatsApp
          onConnected={setMessengerConnected}
          alreadyConnected={false}
          error={error}
          onError={setError}
        />
      );
    case '3b':
      return (
        <PickGroup
          groups={groups}
          onGroupsFetched={setGroups}
          onComplete={setComplete}
          error={error}
          onError={setError}
        />
      );
    case 'complete':
      return <Complete onLogout={resetAll} messenger={messenger} />;
  }
}
