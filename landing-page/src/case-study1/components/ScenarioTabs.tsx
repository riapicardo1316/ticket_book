import './ScenarioTabs.css'

const TABS = [
  { id: 'morning', label: 'Morning Briefing' },
  { id: 'sales', label: 'Sales Brief' },
  { id: 'ask', label: 'Ask Synth' },
  { id: 'inventory', label: 'Stock Alert' },
  { id: 'customer', label: 'Customer Check' },
]

function ScenarioTabs({ activeId, onSelect }: { activeId: string; onSelect: (id: string) => void }) {
  return (
    <div className="tg-tabs">
      {TABS.map((tab) => (
        <button
          key={tab.id}
          className={`tg-tabs__tab ${tab.id === activeId ? 'tg-tabs__tab--active' : ''}`}
          onClick={() => onSelect(tab.id)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  )
}

export default ScenarioTabs
