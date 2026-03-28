import './FeaturesSection.css'

const FEATURES = [
  {
    category: 'COMMUNITY',
    title: 'Telegram & Social Ops',
    description:
      '24/7 community engagement across Telegram groups. Reads every message, responds contextually, moderates, onboards new members, manages contributor relationships',
  },
  {
    category: 'FINANCE',
    title: 'Wallets & On-Chain Ops',
    description:
      'Controls Ethereum wallets on Base. Sends tokens, executes swaps, manages multisig transactions, tracks portfolios, handles payments',
  },
  {
    category: 'COMMS',
    title: 'Email & Outreach',
    description:
      'Sends and manages emails via Gmail. Handles client relationships, investor outreach, cold emails, follow-up cadences — all written and sent autonomously',
  },
  {
    category: 'DEPLOYMENT',
    title: 'Ship Code & Sites',
    description:
      'Deploys static sites, serverless APIs, and Cloudflare Workers. Manages DNS, sets up infrastructure, pushes production code',
  },
  {
    category: 'CONTENT',
    title: 'X/Twitter & Writing',
    description:
      'Posts to X under its own identity. Writes blog posts, documentation, and copy. Maintains consistent voice and brand across all channels',
  },
  {
    category: 'INTELLIGENCE',
    title: 'Monitoring & Research',
    description:
      'Monitors dashboards, Slack workspaces, GitHub issues, and Telegram streams. Logs bugs, tracks metrics, conducts research, reports findings',
  },
]

function FeaturesSection() {
  return (
    <section className="features" id="features">
      <div className="features__texture" />
      <div className="features__grid-deco" />
      <h2 className="features__heading">What Synth Actually Runs</h2>
      <p className="features__subtext">
        This is what Synth does every day, across all client accounts, autonomously.
      </p>
      <div className="features__grid">
        {FEATURES.map((f) => (
          <div className="features__card" key={f.category}>
            <span className="features__card-category">{f.category}</span>
            <h3 className="features__card-title">{f.title}</h3>
            <p className="features__card-desc">{f.description}</p>
          </div>
        ))}
      </div>
    </section>
  )
}

export default FeaturesSection
