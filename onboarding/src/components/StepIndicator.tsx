import { zeroPad } from '../utils/format';

interface StepIndicatorProps {
  current: number;
  total: number;
}

const STEP_LABELS: Record<number, string> = {
  1: 'ACCOUNT',
  2: 'MESSENGER',
  3: 'CONNECT',
  4: 'DONE',
};

export default function StepIndicator({ current, total }: StepIndicatorProps) {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        marginBottom: 40,
      }}
    >
      {Array.from({ length: total }, (_, i) => {
        const stepNum = i + 1;
        const isActive = stepNum === current;
        const isComplete = stepNum < current;

        const color = isComplete
          ? 'var(--accent)'
          : isActive
            ? 'var(--text-primary)'
            : 'var(--border)';

        const numberPrefix = isComplete ? '✓ ' : '';
        const numberFontWeight = isActive ? 600 : 400;

        return (
          <div key={stepNum} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {/* Step block */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              {/* Step number */}
              <span
                style={{
                  fontFamily: "'Geist Mono', monospace",
                  fontSize: 12,
                  color,
                  fontWeight: numberFontWeight,
                  lineHeight: 1,
                }}
              >
                {numberPrefix}{zeroPad(stepNum)}
              </span>
              {/* Step label */}
              <span
                style={{
                  fontSize: 10,
                  letterSpacing: '0.08em',
                  textTransform: 'uppercase',
                  color,
                  lineHeight: 1,
                }}
              >
                {STEP_LABELS[stepNum] ?? `STEP ${stepNum}`}
              </span>
            </div>

            {/* Connector line (not after last step) */}
            {stepNum < total && (
              <div
                style={{
                  width: 24,
                  height: 1,
                  background: 'var(--border)',
                  flexShrink: 0,
                }}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
