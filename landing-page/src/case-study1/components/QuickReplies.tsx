import type { QuickReply } from '../data/types.ts'
import './QuickReplies.css'

function QuickReplies({ replies, onSelect }: { replies: QuickReply[]; onSelect: (reply: QuickReply) => void }) {
  return (
    <div className="tg-quick-replies">
      {replies.map((r) => (
        <button className="tg-quick-replies__btn" key={r.label} onClick={() => onSelect(r)}>
          {r.label}
        </button>
      ))}
    </div>
  )
}

export default QuickReplies
