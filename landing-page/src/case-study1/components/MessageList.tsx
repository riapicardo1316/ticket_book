import { useEffect, useRef } from 'react'
import type { Message as MessageType, QuickReply } from '../data/types.ts'
import Message from './Message.tsx'
import TypingIndicator from './TypingIndicator.tsx'
import QuickReplies from './QuickReplies.tsx'
import './MessageList.css'

function MessageList({
  messages,
  isTyping,
  quickReplies,
  onQuickReply,
  dateSeparator,
}: {
  messages: MessageType[]
  isTyping: boolean
  quickReplies: QuickReply[]
  onQuickReply: (reply: QuickReply) => void
  dateSeparator: string
}) {
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages.length, isTyping, quickReplies.length])

  return (
    <div className="tg-message-list">
      <div className="tg-message-list__date-sep">
        <span>{dateSeparator}</span>
      </div>
      {messages.map((msg) => (
        <Message message={msg} key={msg.id} />
      ))}
      {isTyping && <TypingIndicator />}
      {quickReplies.length > 0 && (
        <QuickReplies replies={quickReplies} onSelect={onQuickReply} />
      )}
      <div ref={bottomRef} />
    </div>
  )
}

export default MessageList
