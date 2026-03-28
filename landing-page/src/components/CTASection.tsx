import './CTASection.css'

function DiamondIcon({ size = 32 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
    >
      <path d="M12 2 L22 12 L12 22 L2 12 Z" />
      <path d="M12 2 L17 12 L12 22" opacity="0.5" />
      <path d="M12 2 L7 12 L12 22" opacity="0.5" />
      <path d="M2 12 L22 12" opacity="0.3" />
    </svg>
  )
}

function CTASection() {
  return (
    <section className="cta" id="cta">
      <div className="cta__texture" />
      <div className="cta__icon">
        <DiamondIcon />
      </div>
      <h2 className="cta__heading">Ready to Put Synth to Work?</h2>
      <p className="cta__subtext">
        Connect your accounts. Your agent starts in under 2 minutes.
      </p>
      <a href="/synthclaw/" className="cta__button">Get Started</a>
    </section>
  )
}

export default CTASection
