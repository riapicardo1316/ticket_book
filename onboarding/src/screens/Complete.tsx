import { useState } from 'react';
import Layout from '../components/Layout';

interface CompleteProps {
  onLogout?: () => void;
  messenger?: 'whatsapp' | 'telegram' | null;
}

export default function Complete({ onLogout, messenger }: CompleteProps) {
  const [loggingOut, setLoggingOut] = useState(false);

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await fetch('/api/reset', { method: 'POST' });
    } catch {
      // Server exits after reset, so connection error is expected
    }
    // Always reset frontend state — server restarts after flushing data
    if (onLogout) onLogout();
  };

  const messengerName = messenger === 'telegram' ? 'Telegram' : 'WhatsApp';
  const messengerLink =
    messenger === 'telegram' ? 'https://t.me/SynthAssistBot' : 'https://wa.me';

  return (
    <Layout step="complete">
      <div
        className="screen-enter screen-active"
        style={{ textAlign: 'center' }}
      >
        <div
          style={{
            fontSize: 56,
            color: 'var(--accent)',
            marginBottom: 16,
            lineHeight: 1,
          }}
        >
          &#10003;
        </div>

        <h1 style={{ fontSize: 32, fontWeight: 700, marginBottom: 8 }}>
          You're all set.
        </h1>
        <p
          style={{
            fontSize: 15,
            color: 'var(--text-secondary)',
            marginBottom: 40,
          }}
        >
          Synth Claw is ready on {messengerName}.
        </p>

        <a
          href={messengerLink}
          target="_blank"
          rel="noopener noreferrer"
          style={{
            display: 'block',
            width: '100%',
            padding: '14px 24px',
            background: 'var(--accent)',
            color: '#fff',
            border: 'none',
            borderRadius: 2,
            fontSize: 14,
            fontWeight: 600,
            letterSpacing: '0.08em',
            textTransform: 'uppercase',
            textDecoration: 'none',
            boxSizing: 'border-box',
            fontFamily: '"Geist", sans-serif',
            cursor: 'pointer',
          }}
        >
          OPEN SYNTH CLAW &#8594;
        </a>

        <button
          onClick={handleLogout}
          disabled={loggingOut}
          style={{
            marginTop: 24,
            background: 'none',
            border: 'none',
            fontSize: 13,
            color: 'var(--text-secondary)',
            cursor: loggingOut ? 'not-allowed' : 'pointer',
            opacity: loggingOut ? 0.5 : 1,
            fontFamily: '"Geist", sans-serif',
            textDecoration: 'none',
          }}
          onMouseEnter={(e) => {
            if (!loggingOut) {
              e.currentTarget.style.color = 'var(--text-primary)';
              e.currentTarget.style.textDecoration = 'underline';
            }
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.color = 'var(--text-secondary)';
            e.currentTarget.style.textDecoration = 'none';
          }}
        >
          {loggingOut ? 'Resetting...' : 'Reset & logout'}
        </button>
      </div>
    </Layout>
  );
}
