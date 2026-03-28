import type { ReactNode } from 'react'
import './TelegramFrame.css'

function TelegramFrame({ sidebar, children }: { sidebar: ReactNode; children: ReactNode }) {
  return (
    <div className="tg-frame">
      <div className="tg-frame__titlebar">
        <div className="tg-frame__traffic-lights">
          <span className="tg-frame__dot tg-frame__dot--close" />
          <span className="tg-frame__dot tg-frame__dot--minimize" />
          <span className="tg-frame__dot tg-frame__dot--maximize" />
        </div>
        <span className="tg-frame__title">Telegram</span>
      </div>
      <div className="tg-frame__body">
        {sidebar}
        <div className="tg-frame__chat">{children}</div>
      </div>
    </div>
  )
}

export default TelegramFrame
