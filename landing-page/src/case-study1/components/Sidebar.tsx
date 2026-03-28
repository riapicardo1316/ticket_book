import synthAvatar from '../assets/synth-avatar.png'
import './Sidebar.css'

const PLACEHOLDER_CHATS = [
  { name: 'HIN Sales Team', preview: 'Kim: Sending the Weller quote now', time: '10:32' },
  { name: 'Lars & Benjamin', preview: 'See you Monday', time: 'Fri' },
  { name: 'Weller Support', preview: 'Price list attached', time: 'Thu' },
  { name: 'Stannol Nordic', preview: 'Delivery confirmed for March 12', time: 'Wed' },
]

function Sidebar() {
  return (
    <aside className="tg-sidebar">
      <div className="tg-sidebar__search">
        <svg className="tg-sidebar__search-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="11" cy="11" r="8" />
          <line x1="21" y1="21" x2="16.65" y2="16.65" />
        </svg>
        <span className="tg-sidebar__search-text">Search</span>
      </div>

      <div className="tg-sidebar__chat-list">
        <div className="tg-sidebar__chat-item tg-sidebar__chat-item--active">
          <img className="tg-sidebar__avatar tg-sidebar__avatar--bot" src={synthAvatar} alt="Synth" />
          <div className="tg-sidebar__chat-info">
            <div className="tg-sidebar__chat-top">
              <span className="tg-sidebar__chat-name">Synth</span>
              <span className="tg-sidebar__chat-time">7:30</span>
            </div>
            <span className="tg-sidebar__chat-preview">Good morning Lars. Here's your day.</span>
          </div>
          <div className="tg-sidebar__online-dot" />
        </div>

        {PLACEHOLDER_CHATS.map((chat) => (
          <div className="tg-sidebar__chat-item" key={chat.name}>
            <div className="tg-sidebar__avatar">{chat.name[0]}</div>
            <div className="tg-sidebar__chat-info">
              <div className="tg-sidebar__chat-top">
                <span className="tg-sidebar__chat-name">{chat.name}</span>
                <span className="tg-sidebar__chat-time">{chat.time}</span>
              </div>
              <span className="tg-sidebar__chat-preview">{chat.preview}</span>
            </div>
          </div>
        ))}
      </div>

      <div className="tg-sidebar__footer">synth.basethesis.com</div>
    </aside>
  )
}

export default Sidebar
