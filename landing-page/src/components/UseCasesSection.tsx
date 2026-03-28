import './UseCasesSection.css'

function NetworkIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none" stroke="currentColor" strokeWidth="1.5">
      <circle cx="20" cy="8" r="4" />
      <circle cx="8" cy="32" r="4" />
      <circle cx="32" cy="32" r="4" />
      <line x1="20" y1="12" x2="8" y2="28" opacity="0.6" />
      <line x1="20" y1="12" x2="32" y2="28" opacity="0.6" />
      <line x1="12" y1="32" x2="28" y2="32" opacity="0.6" />
    </svg>
  )
}

function RocketIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 4 C20 4 28 10 28 22 L24 28 L16 28 L12 22 C12 10 20 4 20 4Z" />
      <line x1="20" y1="28" x2="20" y2="36" />
      <line x1="14" y1="34" x2="26" y2="34" opacity="0.5" />
      <circle cx="20" cy="18" r="3" opacity="0.6" />
    </svg>
  )
}

function TerminalIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <rect x="4" y="6" width="32" height="28" rx="2" />
      <line x1="4" y1="12" x2="36" y2="12" opacity="0.4" />
      <polyline points="10,20 16,24 10,28" />
      <line x1="20" y1="28" x2="28" y2="28" opacity="0.5" />
    </svg>
  )
}

const SCENARIOS = [
  {
    icon: <NetworkIcon />,
    title: 'FOR DAOS',
    description:
      'Community management, treasury ops, contributor coordination — one agent handles the full stack.',
  },
  {
    icon: <RocketIcon />,
    title: 'FOR STARTUPS',
    description:
      'Ship code, send outreach, manage socials, monitor infra. Your first autonomous employee.',
  },
  {
    icon: <TerminalIcon />,
    title: 'FOR DEV TEAMS',
    description:
      'CI/CD deployments, issue triage, documentation, Slack monitoring — integrated into your existing workflow.',
  },
]

const BEFORE = [
  '5 tools, 3 dashboards, manual follow-ups',
  'Context lost between platforms',
  'Tasks falling through the cracks',
  'Hiring for ops you can\'t afford',
]

const AFTER = [
  'One agent. Runs autonomously. Reports back.',
  'Full context across every channel',
  'Nothing missed. Everything logged.',
  'Operates 24/7 at a fraction of the cost',
]

function UseCasesSection() {
  return (
    <section className="use-cases" id="use-cases">
      <div className="use-cases__scenarios">
        <div className="use-cases__halftone-strip" />
        <h2 className="use-cases__heading">Built For</h2>
        <div className="use-cases__cards">
          {SCENARIOS.map((s) => (
            <div className="use-cases__card" key={s.title}>
              <div className="use-cases__card-icon">{s.icon}</div>
              <h3 className="use-cases__card-title">{s.title}</h3>
              <p className="use-cases__card-desc">{s.description}</p>
            </div>
          ))}
        </div>
      </div>

      <div className="use-cases__compare">
        <div className="use-cases__compare-col">
          <h3 className="use-cases__compare-label use-cases__compare-label--before">Before</h3>
          <ul className="use-cases__compare-list">
            {BEFORE.map((item) => (
              <li className="use-cases__compare-item" key={item}>{item}</li>
            ))}
          </ul>
        </div>
        <div className="use-cases__divider" />
        <div className="use-cases__compare-col">
          <h3 className="use-cases__compare-label use-cases__compare-label--after">After Synth</h3>
          <ul className="use-cases__compare-list">
            {AFTER.map((item) => (
              <li className="use-cases__compare-item" key={item}>{item}</li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  )
}

export default UseCasesSection
