interface ErrorBannerProps {
  message: string;
  onDismiss?: () => void;
}

export default function ErrorBanner({ message, onDismiss }: ErrorBannerProps) {
  return (
    <div
      style={{
        background: '#FEF2F2',
        border: '1px solid #FECACA',
        borderRadius: 4,
        padding: '12px 16px',
        marginBottom: 16,
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
      }}
    >
      <span style={{ color: 'var(--error)', fontSize: 14 }}>
        {message}
      </span>
      {onDismiss && (
        <button
          onClick={onDismiss}
          style={{
            background: 'none',
            border: 'none',
            color: 'var(--error)',
            fontSize: 18,
            lineHeight: 1,
            cursor: 'pointer',
            padding: '0 0 0 12px',
            flexShrink: 0,
          }}
        >
          ×
        </button>
      )}
    </div>
  );
}
