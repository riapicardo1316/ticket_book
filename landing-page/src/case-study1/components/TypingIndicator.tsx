import synthAvatar from '../assets/synth-avatar.png'
import './TypingIndicator.css'

function TypingIndicator() {
  return (
    <div className="tg-typing">
      <img className="tg-msg__bot-avatar" src={synthAvatar} alt="Synth" style={{ width: 28, height: 28, borderRadius: '50%', flexShrink: 0, objectFit: 'cover' }} />
      <div className="tg-typing__bubble">
        <div className="tg-typing__dots">
          <span className="tg-typing__dot" />
          <span className="tg-typing__dot" />
          <span className="tg-typing__dot" />
        </div>
      </div>
    </div>
  )
}

export default TypingIndicator
