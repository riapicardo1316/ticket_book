import { useState, useMemo, useEffect } from 'react'
import TelegramFrame from './components/TelegramFrame.tsx'
import Sidebar from './components/Sidebar.tsx'
import ChatHeader from './components/ChatHeader.tsx'
import ScenarioTabs from './components/ScenarioTabs.tsx'
import MessageList from './components/MessageList.tsx'
import InputBar from './components/InputBar.tsx'
import ShowcaseView from './components/ShowcaseView.tsx'
import { useScenarioPlayer } from './hooks/useScenarioPlayer.ts'
import { SCENARIOS } from './data/scenarios.ts'

function App() {
  const [activeTab, setActiveTab] = useState('morning')
  const [showShowcase, setShowShowcase] = useState(false)

  useEffect(() => {
    document.documentElement.classList.toggle('showcase-mode', showShowcase)
  }, [showShowcase])

  const scenario = useMemo(
    () => SCENARIOS.find((s) => s.id === activeTab) ?? SCENARIOS[0],
    [activeTab],
  )

  const { visibleMessages, isTyping, quickReplies, handleQuickReply } =
    useScenarioPlayer(scenario, activeTab)

  if (showShowcase) {
    return <ShowcaseView onBack={() => setShowShowcase(false)} />
  }

  return (
    <TelegramFrame sidebar={<Sidebar />}>
      <ChatHeader onShowcaseClick={() => setShowShowcase(true)}>
        <ScenarioTabs activeId={activeTab} onSelect={setActiveTab} />
      </ChatHeader>
      <MessageList
        messages={visibleMessages}
        isTyping={isTyping}
        quickReplies={quickReplies}
        onQuickReply={handleQuickReply}
        dateSeparator="Monday, March 10"
      />
      <InputBar />
    </TelegramFrame>
  )
}

export default App
