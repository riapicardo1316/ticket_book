import { Suspense } from 'react'
import WireframeScene from './WireframeScene'
import './RightPanel.css'

function RightPanel() {
  return (
    <div className="right-panel">
      {/* Gradient background */}
      <div className="right-panel__gradient" />

      {/* Halftone transition strip at left edge */}
      <div className="right-panel__transition-strip" />

      {/* Top-right decorative grid block */}
      <div className="right-panel__grid-block right-panel__grid-block--top" />

      {/* 3D wireframe canvas */}
      <div className="right-panel__canvas">
        <Suspense fallback={null}>
          <WireframeScene />
        </Suspense>
      </div>
    </div>
  )
}

export default RightPanel
