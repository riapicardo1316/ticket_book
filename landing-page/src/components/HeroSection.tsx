import LeftPanel from './LeftPanel'
import RightPanel from './RightPanel'
import './HeroSection.css'

function HeroSection() {
  return (
    <section className="hero">
      <LeftPanel />
      <RightPanel />
    </section>
  )
}

export default HeroSection
