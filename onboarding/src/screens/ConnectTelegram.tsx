import { useEffect, useState } from 'react';
import Layout from '../components/Layout';
import ErrorBanner from '../components/ErrorBanner';

interface ConnectTelegramProps {
  onConnected: () => void;
  error: string | null;
  onError: (error: string | null) => void;
}

export default function ConnectTelegram({
  onConnected,
  error,
  onError,
}: ConnectTelegramProps) {
  const [linkUrl, setLinkUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [linked, setLinked] = useState(false);

  useEffect(() => {
    const sessionToken = sessionStorage.getItem('sessionToken') || '';

    // Fetch the deep link URL
    fetch('/api/onboarding/telegram/link', {
      headers: { 'X-Session-Token': sessionToken },
    })
      .then((res) => res.json())
      .then((data) => {
        setLinkUrl(data.url);
        setLoading(false);
      })
      .catch(() => {
        onError('Failed to generate Telegram link');
        setLoading(false);
      });

    // Listen for linking via WebSocket
    const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(
      `${wsProtocol}//${window.location.host}/api/onboarding/telegram/status?session=${sessionToken}`,
    );

    ws.onmessage = async (event) => {
      const data = JSON.parse(event.data);
      if (data.type === 'linked') {
        setLinked(true);
        // Call onboarding/complete to start the container before advancing
        try {
          await fetch('/api/onboarding/complete', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Session-Token': sessionToken,
            },
          });
        } catch {
          // Container start may fail but linking succeeded — proceed anyway
        }
        onConnected();
      } else if (data.type === 'error') {
        console.warn('Telegram status WS:', data.message);
      }
    };

    ws.onerror = () => {
      console.warn('Telegram status WebSocket error — will retry on link click');
    };

    return () => {
      ws.close();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (linked) {
    return (
      <Layout step={3}>
        <div className="screen-enter screen-active" style={{ textAlign: 'center' }}>
          <div
            style={{
              color: 'var(--success)',
              fontSize: 40,
              lineHeight: 1,
              marginBottom: 12,
            }}
          >
            ✓
          </div>
          <p style={{ fontSize: 18, fontWeight: 600, color: 'var(--success)' }}>
            Linked!
          </p>
        </div>
      </Layout>
    );
  }

  return (
    <Layout step={3}>
      <div className="screen-enter screen-active">
        <h1 style={{ fontSize: 28, fontWeight: 700, marginBottom: 8 }}>
          Connect Telegram
        </h1>
        <p style={{ fontSize: 15, color: 'var(--text-secondary)', marginBottom: 32 }}>
          Link your Telegram account to Synth Claw.
        </p>

        {error && <ErrorBanner message={error} onDismiss={() => onError(null)} />}

        {loading ? (
          <p style={{ color: 'var(--text-secondary)' }}>Loading...</p>
        ) : linkUrl ? (
          <>
            <a
              href={linkUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                display: 'block',
                width: '100%',
                padding: '14px 24px',
                background: 'var(--accent)',
                color: '#fff',
                borderRadius: 2,
                fontSize: 14,
                fontWeight: 600,
                textDecoration: 'none',
                textAlign: 'center',
                textTransform: 'uppercase',
                letterSpacing: '0.08em',
                marginBottom: 16,
              }}
            >
              Open Synth Claw on Telegram →
            </a>

            <p
              className="status-pulse"
              style={{
                fontFamily: 'Geist Mono, monospace',
                fontSize: 13,
                color: 'var(--text-secondary)',
                textAlign: 'center',
              }}
            >
              Waiting for Telegram link...
            </p>
          </>
        ) : (
          <p style={{ color: 'var(--error)' }}>Failed to generate link</p>
        )}
      </div>
    </Layout>
  );
}
