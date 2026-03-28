import './LeftPanel.css'

function CubeIcon() {
  return (
    <svg width="32" height="32" viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
      <path d="M16 4 L28 11 L28 23 L16 30 L4 23 L4 11 Z" />
      <path d="M16 4 L16 17" />
      <path d="M16 17 L28 11" opacity="0.6" />
      <path d="M16 17 L4 11" opacity="0.6" />
      <path d="M16 17 L16 30" opacity="0.4" />
      <path d="M4 11 L16 17 L28 11" opacity="0.3" fill="currentColor" />
    </svg>
  )
}

function PeopleIcon() {
  return (
    <svg width="32" height="32" viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.5">
      <circle cx="16" cy="7" r="3" />
      <circle cx="7" cy="22" r="3" />
      <circle cx="25" cy="22" r="3" />
      <line x1="16" y1="10" x2="7" y2="19" opacity="0.5" />
      <line x1="16" y1="10" x2="25" y2="19" opacity="0.5" />
      <line x1="10" y1="22" x2="22" y2="22" opacity="0.5" />
      <path d="M12 28 Q7 30 2 28" strokeWidth="1" opacity="0.3" />
      <path d="M20 28 Q25 30 30 28" strokeWidth="1" opacity="0.3" />
      <path d="M12 13 Q16 15 20 13" strokeWidth="1" opacity="0.3" />
    </svg>
  )
}

function LinkIcon() {
  return (
    <svg width="32" height="32" viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <path d="M13 19 L10 22 C8 24 5 24 3 22 C1 20 1 17 3 15 L8 10 C10 8 13 8 15 10" />
      <path d="M19 13 L22 10 C24 8 27 8 29 10 C31 12 31 15 29 17 L24 22 C22 24 19 24 17 22" />
    </svg>
  )
}

const features = [
  {
    icon: <CubeIcon />,
    title: 'POWERED BY THE VOXEL CORE',
    description: 'Powered into voxel contusions and imonendby oakt voxel compute.',
  },
  {
    icon: <PeopleIcon />,
    title: 'HUMAN-LIKE PERFORMANCE',
    description: 'Human-like performance agent close to human level performance.',
  },
  {
    icon: <LinkIcon />,
    title: 'INTEGRATED CONNECTIVITY',
    description: 'Integrated connectivity allow and comra auto-matic connectivity.',
  },
]

function LeftPanel() {
  return (
    <div className="left-panel">
      {/* Decorative halftone strip */}
      <div className="left-panel__halftone-strip" />

      {/* Top zone: brand title on navy */}
      <div className="left-panel__brand">
        <div className="left-panel__brand-texture" />
        <h1 className="left-panel__brand-title">SYNTH</h1>
      </div>

      {/* Middle zone: headline + CTA on cream */}
      <div className="left-panel__content">
        <h2 className="left-panel__headline">
          AN ULTRA-GENERALIST<br />
          AGENT CLOSE TO HUMAN<br />
          LEVEL PERFORMANCE
        </h2>
        <p className="left-panel__subtext">
          THE INTELLIGENT COMPANION FOR A NEW ERA.
        </p>
        <a href="/synthclaw/" className="left-panel__cta">EXPLORE SYNTH</a>
      </div>

      {/* Bottom zone: feature cards on navy */}
      <div className="left-panel__features">
        {features.map((f, i) => (
          <div className="feature-card" key={i} style={{ animationDelay: `${1400 + i * 100}ms` }}>
            <div className="feature-card__top">
              <div className="feature-card__icon">{f.icon}</div>
              <h3 className="feature-card__title">{f.title}</h3>
            </div>
            <div className="feature-card__bottom">
              <p className="feature-card__desc">{f.description}</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

export default LeftPanel
