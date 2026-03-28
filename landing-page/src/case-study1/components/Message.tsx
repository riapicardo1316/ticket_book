import type { Message as MessageType, MessageContent, StatCard, AlertData, HighlightData, CustomerListItem, TableRow, CompanyCard } from '../data/types.ts'
import synthAvatar from '../assets/synth-avatar.png'
import './Message.css'

function renderBold(text: string) {
  const parts = text.split(/\*\*(.*?)\*\*/g)
  return parts.map((part, i) =>
    i % 2 === 1 ? <strong key={i}>{part}</strong> : part
  )
}

function StatCardsBlock({ stats }: { stats: StatCard[] }) {
  return (
    <div className="tg-msg__stat-cards">
      {stats.map((s, i) => (
        <div className="tg-msg__stat-card" key={i} style={{ animationDelay: `${i * 100}ms` }}>
          <span className="tg-msg__stat-label">{s.label}</span>
          <span className="tg-msg__stat-value">{s.value}</span>
          {s.delta && (
            <span className={`tg-msg__stat-delta tg-msg__stat-delta--${s.deltaType || 'neutral'}`}>
              {s.delta}
            </span>
          )}
        </div>
      ))}
    </div>
  )
}

function AlertBlock({ alerts }: { alerts: AlertData[] }) {
  return (
    <>
      {alerts.map((a, i) => (
        <div className={`tg-msg__alert tg-msg__alert--${a.severity}`} key={i}>
          <span className="tg-msg__alert-icon">{a.icon}</span>
          <div className="tg-msg__alert-body">
            <span className="tg-msg__alert-title">{a.title}</span>
            <span className="tg-msg__alert-text">{renderBold(a.body)}</span>
          </div>
        </div>
      ))}
    </>
  )
}

function HighlightBlock({ highlight }: { highlight: HighlightData }) {
  return (
    <div className="tg-msg__highlight">
      <span className="tg-msg__highlight-label">{highlight.label}</span>
      <span className="tg-msg__highlight-text">{renderBold(highlight.text)}</span>
    </div>
  )
}

function CustomerListBlock({ items }: { items: CustomerListItem[] }) {
  return (
    <div className="tg-msg__customer-list">
      {items.map((item, i) => (
        <div className="tg-msg__customer-row" key={i}>
          <span>{item.status}</span>
          <span className="tg-msg__customer-name">{item.name}</span>
          <span className="tg-msg__customer-detail">{item.detail}</span>
        </div>
      ))}
    </div>
  )
}

function TableBlock({ headers, rows }: { headers: string[]; rows: TableRow[] }) {
  return (
    <div className="tg-msg__table-wrap">
      <table className="tg-msg__table">
        <thead>
          <tr>{headers.map((h, i) => <th key={i}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.rank != null && <td className="tg-msg__table-rank">{row.rank}.</td>}
              {row.cells.map((c, j) => <td key={j}>{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function CompanyCardBlock({ card }: { card: CompanyCard }) {
  return (
    <div className="tg-msg__company-card">
      {card.fields.map((f, i) => (
        <div className="tg-msg__company-field" key={i}>
          <span className="tg-msg__company-label">{f.label}</span>
          <span className="tg-msg__company-value">{renderBold(f.value)}</span>
        </div>
      ))}
    </div>
  )
}

function TagsBlock({ tags }: { tags: string[] }) {
  return (
    <div className="tg-msg__tags">
      {tags.map((t, i) => <span className="tg-msg__tag" key={i}>{t}</span>)}
    </div>
  )
}

function renderContent(block: MessageContent, idx: number) {
  switch (block.type) {
    case 'text':
      return <p className="tg-msg__text" key={idx}>{renderBold(block.text)}</p>
    case 'stat-cards':
      return (
        <div key={idx}>
          {block.text && <p className="tg-msg__text">{renderBold(block.text)}</p>}
          <StatCardsBlock stats={block.stats} />
        </div>
      )
    case 'alert':
      return <AlertBlock alerts={block.alerts} key={idx} />
    case 'highlight':
      return <HighlightBlock highlight={block.highlight} key={idx} />
    case 'source-line':
      return <p className="tg-msg__source" key={idx}>{block.text}</p>
    case 'customer-list':
      return <CustomerListBlock items={block.items} key={idx} />
    case 'table':
      return <TableBlock headers={block.headers} rows={block.rows} key={idx} />
    case 'company-card':
      return <CompanyCardBlock card={block.card} key={idx} />
    case 'tags':
      return <TagsBlock tags={block.tags} key={idx} />
  }
}

function Message({ message }: { message: MessageType }) {
  if (message.sender === 'system') {
    return (
      <div className="tg-msg tg-msg--system">
        <span className="tg-msg__system-text">{(message.content[0] as { type: 'text'; text: string }).text}</span>
      </div>
    )
  }

  const isUser = message.sender === 'user'

  return (
    <div className={`tg-msg tg-msg--${message.sender} tg-msg--enter`}>
      {!isUser && <img className="tg-msg__bot-avatar" src={synthAvatar} alt="Synth" />}
      <div className={`tg-msg__bubble tg-msg__bubble--${message.sender}`}>
        {message.content.map((block, i) => renderContent(block, i))}
        <span className="tg-msg__time">{message.timestamp}</span>
      </div>
    </div>
  )
}

export default Message
