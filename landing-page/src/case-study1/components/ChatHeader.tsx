import synthAvatar from '../assets/synth-avatar.png'
import './ChatHeader.css'

function ChatHeader({ children, onShowcaseClick }: { children?: React.ReactNode; onShowcaseClick?: () => void }) {
  return (
    <div className="tg-chat-header">
      <div className="tg-chat-header__main">
        <img className="tg-chat-header__avatar" src={synthAvatar} alt="Synth" />
        <div className="tg-chat-header__info">
          <span className="tg-chat-header__name">Synth</span>
          <span className="tg-chat-header__status">bot · online</span>
        </div>
        <div className="tg-chat-header__icons">
          {onShowcaseClick && (
            <button className="tg-chat-header__showcase-btn" onClick={onShowcaseClick}>
              Full Overview
            </button>
          )}
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><circle cx="12" cy="5" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="12" cy="19" r="1.5"/></svg>
        </div>
      </div>
      {children}
    </div>
  )
}

export default ChatHeader
