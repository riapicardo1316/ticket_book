import { useEffect, useState } from 'react';
import Layout from '../components/Layout';
import GroupCard from '../components/GroupCard';
import ErrorBanner from '../components/ErrorBanner';
import type { Group } from '../hooks/useOnboarding';

interface PickGroupProps {
  groups: Group[];
  onGroupsFetched: (groups: Group[]) => void;
  onComplete: () => void;
  error: string | null;
  onError: (error: string | null) => void;
}

export default function PickGroup({
  groups,
  onGroupsFetched,
  onComplete,
  error,
  onError,
}: PickGroupProps) {
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [loading, setLoading] = useState(groups.length === 0);

  useEffect(() => {
    if (groups.length > 0) return;
    setLoading(true);
    fetch('/api/groups')
      .then((res) => res.json())
      .then((data) => {
        onGroupsFetched(data.groups || []);
        setLoading(false);
      })
      .catch((err) => {
        onError('Failed to fetch groups: ' + (err.message || 'unknown error'));
        setLoading(false);
      });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = groups.filter((g) =>
    g.name.toLowerCase().includes(search.toLowerCase()),
  );

  const handleConfirm = async () => {
    if (!selected || submitting) return;
    const group = groups.find((g) => g.jid === selected);
    if (!group) return;
    setSubmitting(true);
    onError(null);
    try {
      const res = await fetch('/api/setup/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ groupJid: group.jid, groupName: group.name }),
      });
      const data = await res.json();
      if (data.success) {
        onComplete();
      } else {
        onError(data.error || 'Setup failed');
        setSubmitting(false);
        setSelected(null);
      }
    } catch {
      onError('Failed to complete setup');
      setSubmitting(false);
      setSelected(null);
    }
  };

  return (
    <Layout step={3}>
      <div className="screen-enter screen-active">
        <h1 style={{ fontSize: 28, fontWeight: 700, marginBottom: 8 }}>
          Select a group
        </h1>
        <p
          style={{
            fontSize: 15,
            color: 'var(--text-secondary)',
            marginBottom: 24,
          }}
        >
          Choose which WhatsApp group to connect to Synth Claw.
        </p>

        {error && <ErrorBanner message={error} onDismiss={() => onError(null)} />}

        {loading ? (
          <p
            style={{
              fontFamily: '"Geist Mono", monospace',
              fontSize: 13,
              color: 'var(--text-secondary)',
            }}
          >
            Loading groups...
          </p>
        ) : (
          <>
            <input
              type="text"
              placeholder="Search groups..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{
                width: '100%',
                padding: '10px 14px',
                border: '1px solid var(--border)',
                borderRadius: 4,
                fontFamily: '"Geist", sans-serif',
                fontSize: 15,
                color: 'var(--text-primary)',
                marginBottom: 16,
                outline: 'none',
                boxSizing: 'border-box',
                background: 'var(--bg)',
              }}
              onFocus={(e) => {
                e.currentTarget.style.borderColor = 'var(--border-strong)';
              }}
              onBlur={(e) => {
                e.currentTarget.style.borderColor = 'var(--border)';
              }}
            />

            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                maxHeight: 320,
                overflowY: 'auto',
              }}
            >
              {filtered.length === 0 ? (
                <p style={{ color: 'var(--text-secondary)', padding: 16 }}>
                  No groups found. Create one on WhatsApp first.
                </p>
              ) : (
                filtered.map((group) => (
                  <GroupCard
                    key={group.jid}
                    name={group.name}
                    participantCount={group.participantCount}
                    selected={selected === group.jid}
                    onClick={() => !submitting && setSelected(group.jid)}
                  />
                ))
              )}
            </div>

            <button
              onClick={handleConfirm}
              disabled={!selected || submitting}
              style={{
                marginTop: 24,
                width: '100%',
                padding: '14px 24px',
                background: 'var(--text-primary)',
                color: '#FFFFFF',
                border: 'none',
                borderRadius: 2,
                fontSize: 14,
                fontWeight: 600,
                letterSpacing: '0.08em',
                textTransform: 'uppercase',
                cursor: !selected || submitting ? 'not-allowed' : 'pointer',
                opacity: !selected || submitting ? 0.35 : 1,
                fontFamily: '"Geist", sans-serif',
              }}
            >
              {submitting ? 'Confirming...' : 'CONFIRM GROUP \u2192'}
            </button>
          </>
        )}
      </div>
    </Layout>
  );
}
