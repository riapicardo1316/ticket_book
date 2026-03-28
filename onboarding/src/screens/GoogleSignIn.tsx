import { useState } from 'react';
import Layout from '../components/Layout';
import ErrorBanner from '../components/ErrorBanner';

interface GoogleSignInProps {
  onConnected: (sessionToken: string) => void;
  alreadyConnected: boolean;
  error: string | null;
  onError: (error: string | null) => void;
}

const GoogleGIcon = () => (
  <svg
    width="20"
    height="20"
    viewBox="0 0 24 24"
    style={{ verticalAlign: 'middle', marginRight: 10 }}
  >
    <path
      d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      fill="#4285F4"
    />
    <path
      d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      fill="#34A853"
    />
    <path
      d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
      fill="#FBBC05"
    />
    <path
      d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      fill="#EA4335"
    />
  </svg>
);

export default function GoogleSignIn({
  onConnected,
  alreadyConnected,
  error,
  onError,
}: GoogleSignInProps) {
  const [loading, setLoading] = useState(false);

  if (alreadyConnected) {
    return (
      <Layout step={1}>
        <div className="screen-enter screen-active">
          <h1 style={{ fontSize: 32, fontWeight: 700, marginBottom: 8 }}>
            Sign in to get started
          </h1>
          <p
            style={{
              fontSize: 15,
              color: 'var(--text-secondary)',
              marginBottom: 40,
            }}
          >
            We'll use your Google account to create your Synth Claw session.
          </p>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              marginBottom: 24,
            }}
          >
            <span style={{ color: 'var(--accent)', fontSize: 24 }}>✓</span>
            <span style={{ fontSize: 15, fontWeight: 600 }}>Connected</span>
          </div>

          <button
            onClick={() => onConnected(sessionStorage.getItem('sessionToken') || '')}
            style={{
              width: '100%',
              padding: '14px 24px',
              background: 'var(--text-primary)',
              color: '#FFFFFF',
              border: 'none',
              borderRadius: 2,
              fontSize: 14,
              fontWeight: 600,
              textTransform: 'uppercase',
              letterSpacing: '0.08em',
              cursor: 'pointer',
            }}
          >
            CONTINUE →
          </button>
        </div>
      </Layout>
    );
  }

  const handleSignIn = async () => {
    setLoading(true);
    onError(null);
    try {
      const res = await fetch('/api/auth/google/url');
      const data = await res.json();
      if (data.url) {
        window.location.href = data.url;
      } else {
        onError(data.error || 'Failed to get sign-in URL');
        setLoading(false);
      }
    } catch {
      onError('Failed to connect to Synth Claw API');
      setLoading(false);
    }
  };

  return (
    <Layout step={1}>
      <div className="screen-enter screen-active">
        <h1 style={{ fontSize: 32, fontWeight: 700, marginBottom: 8 }}>
          Sign in to get started
        </h1>
        <p
          style={{
            fontSize: 15,
            color: 'var(--text-secondary)',
            marginBottom: 40,
          }}
        >
          We'll use your Google account to create your Synth Claw session.
        </p>

        {error && <ErrorBanner message={error} onDismiss={() => onError(null)} />}

        {loading ? (
          <p style={{ color: 'var(--text-secondary)', fontSize: 15 }}>
            Connecting...
          </p>
        ) : (
          <button
            onClick={handleSignIn}
            disabled={loading}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '100%',
              padding: '14px 24px',
              background: 'var(--text-primary)',
              color: '#FFFFFF',
              border: 'none',
              borderRadius: 2,
              fontSize: 14,
              fontWeight: 600,
              textTransform: 'uppercase',
              letterSpacing: '0.08em',
              cursor: 'pointer',
            }}
          >
            <GoogleGIcon />
            SIGN IN WITH GOOGLE
          </button>
        )}
      </div>
    </Layout>
  );
}
