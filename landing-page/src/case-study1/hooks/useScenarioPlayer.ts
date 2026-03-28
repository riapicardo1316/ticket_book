import { useState, useEffect, useRef, useCallback } from 'react'
import type { Message, QuickReply, Scenario } from '../data/types.ts'

export function useScenarioPlayer(scenario: Scenario, activeId: string) {
  const [visibleMessages, setVisibleMessages] = useState<Message[]>([])
  const [isTyping, setIsTyping] = useState(false)
  const [quickReplies, setQuickReplies] = useState<QuickReply[]>([])
  const timeoutRefs = useRef<ReturnType<typeof setTimeout>[]>([])

  const clearAllTimeouts = useCallback(() => {
    timeoutRefs.current.forEach(clearTimeout)
    timeoutRefs.current = []
  }, [])

  const scheduleMessages = useCallback((messages: Message[], startDelay: number) => {
    let cumulativeDelay = startDelay

    messages.forEach((msg) => {
      if (msg.sender === 'bot') {
        // Show typing indicator
        const typingTimeout = setTimeout(() => {
          setIsTyping(true)
          setQuickReplies([])
        }, cumulativeDelay)
        timeoutRefs.current.push(typingTimeout)

        cumulativeDelay += msg.typingDuration ?? 1500

        // Show message
        const msgTimeout = setTimeout(() => {
          setIsTyping(false)
          setVisibleMessages((prev) => [...prev, msg])
          if (msg.quickReplies) {
            const qrTimeout = setTimeout(() => setQuickReplies(msg.quickReplies!), 400)
            timeoutRefs.current.push(qrTimeout)
          }
        }, cumulativeDelay)
        timeoutRefs.current.push(msgTimeout)

        cumulativeDelay += msg.delay ?? 800
      } else if (msg.sender === 'system') {
        const sysTimeout = setTimeout(() => {
          setVisibleMessages((prev) => [...prev, msg])
        }, cumulativeDelay)
        timeoutRefs.current.push(sysTimeout)
        cumulativeDelay += 400
      } else {
        // User messages appear quickly (no typing indicator)
        const userTimeout = setTimeout(() => {
          setVisibleMessages((prev) => [...prev, msg])
        }, cumulativeDelay)
        timeoutRefs.current.push(userTimeout)
        cumulativeDelay += msg.delay ?? 400
      }
    })

    return cumulativeDelay
  }, [])

  // Reset and play when scenario changes
  useEffect(() => {
    clearAllTimeouts()
    setVisibleMessages([])
    setIsTyping(false)
    setQuickReplies([])

    scheduleMessages(scenario.messages, 300)

    return clearAllTimeouts
  }, [activeId, scenario, clearAllTimeouts, scheduleMessages])

  const handleQuickReply = useCallback((reply: QuickReply) => {
    clearAllTimeouts()
    setQuickReplies([])
    setIsTyping(false)

    // Add user message
    const userMsg: Message = {
      id: `user-${Date.now()}`,
      sender: 'user',
      timestamp: '',
      content: [{ type: 'text', text: reply.label }],
    }
    setVisibleMessages((prev) => [...prev, userMsg])

    // Schedule follow-up messages
    if (reply.followUpMessages.length > 0) {
      scheduleMessages(reply.followUpMessages, 600)
    }
  }, [clearAllTimeouts, scheduleMessages])

  return { visibleMessages, isTyping, quickReplies, handleQuickReply }
}
