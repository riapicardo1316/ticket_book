import { ReactNode } from 'react';
import type { OnboardingState } from '../hooks/useOnboarding';
import StepIndicator from './StepIndicator';
import ImageCarousel from './ImageCarousel';
import { zeroPad, TOTAL_STEPS } from '../utils/format';

interface LayoutProps {
  step: OnboardingState['step'];
  children: ReactNode;
}

function stepToNumber(step: OnboardingState['step']): number {
  if (step === 'complete') return TOTAL_STEPS;
  if (step === '3b') return 3;
  return step;
}

export default function Layout({ step, children }: LayoutProps) {
  const currentStep = stepToNumber(step);

  return (
    <div style={{ minHeight: '100vh' }}>
      {/* Fixed header */}
      <header
        style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          zIndex: 100,
          background: 'var(--bg)',
          borderBottom: '1px solid var(--border)',
        }}
      >
        <div
          style={{
            maxWidth: 1200,
            margin: '0 auto',
            padding: '0 24px',
            height: 56,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          {/* Wordmark */}
          <span
            style={{
              fontWeight: 600,
              fontSize: 18,
              letterSpacing: '-0.02em',
              color: 'var(--text-primary)',
            }}
          >
            synth claw
          </span>

          {/* Step counter */}
          <span
            style={{
              fontFamily: "'Geist Mono', monospace",
              fontSize: 13,
              color: 'var(--text-secondary)',
            }}
          >
            {zeroPad(currentStep)} / {zeroPad(TOTAL_STEPS)}
          </span>
        </div>
      </header>

      {/* Two-column content area */}
      <div
        className="layout-columns"
        style={{
          paddingTop: 56,
          minHeight: '100vh',
          display: 'flex',
        }}
      >
        {/* Left column — form content */}
        <div
          className="layout-form"
          style={{
            width: '50%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <div
            style={{
              maxWidth: 480,
              width: '100%',
              padding: '48px 24px',
            }}
          >
            <StepIndicator current={currentStep} total={TOTAL_STEPS} />
            {children}
          </div>
        </div>

        {/* Right column — image showcase */}
        <div
          className="layout-image"
          style={{
            width: '50%',
            padding: '24px 24px 24px 0',
            display: 'flex',
            alignItems: 'center',
          }}
        >
          <ImageCarousel />
        </div>
      </div>
    </div>
  );
}
