import { useState } from 'react';
import Layout from '../components/Layout';
import MessengerCard from '../components/MessengerCard';
import ErrorBanner from '../components/ErrorBanner';

interface PickMessengerProps {
  onSelected: (messenger: 'whatsapp' | 'telegram') => void;
  error: string | null;
  onError: (error: string | null) => void;
}

export default function PickMessenger({
  onSelected,
  error,
  onError,
}: PickMessengerProps) {
  const [selected, setSelected] = useState<'whatsapp' | 'telegram' | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleContinue = async () => {
    if (!selected) return;
    setSubmitting(true);
    onError(null);
    try {
      const res = await fetch('/api/onboarding/messenger', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Session-Token': sessionStorage.getItem('sessionToken') || '',
        },
        body: JSON.stringify({ messenger: selected }),
      });
      const data = await res.json();
      if (res.ok) {
        onSelected(selected);
      } else {
        onError(data.error || 'Failed to save choice');
        setSubmitting(false);
      }
    } catch {
      onError('Failed to connect to server');
      setSubmitting(false);
    }
  };

  return (
    <Layout step={2}>
      <div className="screen-enter screen-active">
        <h1 style={{ fontSize: 28, fontWeight: 700, marginBottom: 8 }}>
          Choose your messenger
        </h1>
        <p
          style={{
            fontSize: 15,
            color: 'var(--text-secondary)',
            marginBottom: 32,
          }}
        >
          Select how you'll interact with Synth Claw.
        </p>

        {error && <ErrorBanner message={error} onDismiss={() => onError(null)} />}

        <div style={{ display: 'flex', flexDirection: 'row', gap: 16 }}>
          <MessengerCard
            title="WhatsApp"
            description="Coming soon"
            icon={<span style={{ opacity: 0.4 }}>💬</span>}
            selected={false}
            onClick={() => {}}
            disabled
          />
          <MessengerCard
            title="Telegram"
            description="One tap — open in Telegram"
            icon={<span>✈️</span>}
            selected={selected === 'telegram'}
            onClick={() => setSelected('telegram')}
          />
        </div>

        <button
          onClick={handleContinue}
          disabled={!selected || submitting}
          style={{
            marginTop: 32,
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
            cursor: selected && !submitting ? 'pointer' : 'not-allowed',
            opacity: !selected || submitting ? 0.35 : 1,
          }}
        >
          {submitting ? 'Saving...' : 'CONTINUE →'}
        </button>
      </div>
    </Layout>
  );
}
