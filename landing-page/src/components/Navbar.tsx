import './Navbar.css'

function DiamondIcon({ size = 18 }: { size?: number }) {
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

function Navbar() {
  return (
    <nav className="navbar">
      <div className="navbar__logo">
        <DiamondIcon />
        <span className="navbar__logo-text">SYNTH</span>
      </div>
      <div className="navbar__links">
        <a href="#features" className="navbar__link">FEATURES</a>
        <a href="#use-cases" className="navbar__link">USE CASES</a>
        <a href="#cta" className="navbar__link">GET STARTED</a>
        <a href="/synthclaw/" className="navbar__login">LOGIN</a>
      </div>
    </nav>
  )
}

export default Navbar
