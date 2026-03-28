import './Footer.css'

function DiamondIcon({ size = 14 }: { size?: number }) {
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
    </svg>
  )
}

function Footer() {
  return (
    <footer className="footer">
      <div className="footer__texture" />

      <div className="footer__top">
        <div className="footer__brand">
          <div className="footer__brand-logo">
            <DiamondIcon size={18} />
            <span className="footer__brand-name">SYNTH</span>
          </div>
          <p className="footer__brand-tagline">
            The intelligent companion for a new era.
          </p>
        </div>

        <div>
          <h4 className="footer__col-heading">Product</h4>
          <div className="footer__col-links">
            <a href="#features" className="footer__col-link">Features</a>
            <a href="#use-cases" className="footer__col-link">Use Cases</a>
            <a href="/synthclaw/" className="footer__col-link">Get Started</a>
          </div>
        </div>

        <div>
          <h4 className="footer__col-heading">Connect</h4>
          <div className="footer__col-links">
            <a href="https://x.com/SynthAGI" className="footer__col-link" target="_blank" rel="noopener noreferrer">X / Twitter</a>
            <a href="https://t.me/SynthAssistBot" className="footer__col-link" target="_blank" rel="noopener noreferrer">Telegram</a>
            <a href="https://github.com/BaseThesis-Labs" className="footer__col-link" target="_blank" rel="noopener noreferrer">GitHub</a>
          </div>
        </div>
      </div>

      <div className="footer__bottom">
        <span className="footer__copyright">&copy; SYNTH 2026</span>
        <div className="footer__bottom-icon">
          <DiamondIcon />
        </div>
      </div>
    </footer>
  )
}

export default Footer
