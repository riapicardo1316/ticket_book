import type { Message as MessageType } from '../data/types.ts'
import { SCENARIOS } from '../data/scenarios.ts'
import Message from './Message.tsx'
import './ShowcaseView.css'

const TAB_DESCRIPTIONS: Record<string, string> = {
  morning: 'Synth delivers a personalized daily briefing every morning — orders, pipeline, calendar, and proactive alerts — so the sales director starts the day fully informed.',
  sales: 'Before every client meeting, Synth prepares a complete brief: company profile, recent interactions, open orders, and suggested talking points pulled from CRM, email, and ERP.',
  ask: 'Sales reps can ask Synth anything in natural language. It searches across Business Central, email, and credit databases to answer in seconds what used to take hours of manual lookup.',
  inventory: 'Synth monitors stock levels continuously and proactively alerts when items drop below thresholds — with recommended actions and one-click PO drafts.',
  customer: 'Instant customer health checks combining financial data, payment history, and credit ratings. Synth flags risks and recommends concrete actions.',
}

function flattenQuickReplies(msg: MessageType): MessageType[] {
  const result: MessageType[] = [msg]
  if (msg.quickReplies) {
    for (const qr of msg.quickReplies) {
      // Add a synthetic user message for the quick reply label
      result.push({
        id: `${msg.id}-qr-user-${qr.label}`,
        sender: 'user',
        timestamp: '',
        content: [{ type: 'text', text: qr.label }],
      })
      for (const followUp of qr.followUpMessages) {
        result.push(followUp)
      }
    }
  }
  return result
}

function ShowcaseView({ onBack }: { onBack: () => void }) {
  return (
    <div className="showcase">
      <div className="showcase__topbar">
        <button className="showcase__back-btn" onClick={onBack}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/></svg>
          Back to Demo
        </button>
      </div>
      <div className="showcase__header">
        <h1 className="showcase__title">Synth for HIN A/S</h1>
        <p className="showcase__subtitle">
          How a 125-year-old Danish electronics distributor uses an AI assistant to run sales, inventory, and customer management — all from one chat interface.
        </p>
      </div>

      {SCENARIOS.map((scenario) => {
        const allMessages = scenario.messages.flatMap(flattenQuickReplies)

        return (
          <section className="showcase__section" key={scenario.id}>
            <div className="showcase__section-header">
              <h2 className="showcase__section-title">{scenario.label}</h2>
              <p className="showcase__section-desc">{TAB_DESCRIPTIONS[scenario.id]}</p>
            </div>
            <div className="showcase__chat-container">
              <div className="showcase__chat-window">
                {allMessages.map((msg) => (
                  <Message message={msg} key={msg.id} />
                ))}
              </div>
            </div>
          </section>
        )
      })}

      <div className="showcase__footer">
        <p>Built with <strong>Synth</strong> by BaseThesis Labs — synth.basethesis.com</p>
      </div>
    </div>
  )
}

export default ShowcaseView
