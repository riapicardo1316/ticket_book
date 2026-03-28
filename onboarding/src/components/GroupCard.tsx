interface GroupCardProps {
  name: string;
  participantCount: number;
  selected: boolean;
  onClick: () => void;
}

export default function GroupCard({
  name,
  participantCount,
  selected,
  onClick,
}: GroupCardProps) {
  return (
    <button
      onClick={onClick}
      style={{
        width: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '16px 20px',
        background: selected ? 'var(--accent-dim)' : 'var(--bg)',
        border: `1px solid ${selected ? 'var(--accent)' : 'var(--border)'}`,
        borderRadius: 4,
        cursor: 'pointer',
        transition: 'border-color 150ms ease',
        color: 'var(--text-primary)',
        textAlign: 'left',
      }}
      onMouseEnter={(e) => {
        if (!selected) {
          e.currentTarget.style.borderColor = 'var(--border-strong)';
        }
      }}
      onMouseLeave={(e) => {
        if (!selected) {
          e.currentTarget.style.borderColor = 'var(--border)';
        }
      }}
    >
      <span style={{ fontWeight: 600, fontSize: 15, color: 'var(--text-primary)' }}>
        {name}
      </span>
      {participantCount > 0 && (
        <span
          style={{
            fontFamily: '"Geist Mono", monospace',
            fontSize: 13,
            color: 'var(--text-secondary)',
          }}
        >
          {participantCount} members
        </span>
      )}
    </button>
  );
}
