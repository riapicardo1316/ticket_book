import { useRef, useMemo, useCallback } from 'react'
import { Canvas, useFrame } from '@react-three/fiber'
import * as THREE from 'three'

/* ── Halftone shader ──────────────────────────────────── */

const vertexShader = `
  varying vec3 vNormal;
  void main() {
    vNormal = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`

const fragmentShader = `
  precision mediump float;
  varying vec3 vNormal;
  uniform vec3 uColor;
  uniform vec3 uLightDir;
  uniform float uDotScale;
  uniform float uAlpha;

  void main() {
    vec3 n = normalize(vNormal);
    vec3 l = normalize(uLightDir);

    float NdotL = dot(n, l);
    float brightness = clamp(NdotL, 0.0, 1.0);
    brightness = 0.12 + brightness * 0.88;

    float dotRadius = mix(2.8, 0.2, brightness);
    vec2 gridPos = mod(gl_FragCoord.xy, uDotScale) - uDotScale * 0.5;
    float dist = length(gridPos);

    if (dist > dotRadius) {
      discard;
    }

    gl_FragColor = vec4(uColor, uAlpha);
  }
`

/* ── Create face grid lines (horizontal/vertical subdivisions on each face) ── */

function createFaceGridLines(size: number, divisions: number): THREE.BufferGeometry {
  const h = size / 2
  const points: number[] = []

  for (let i = 1; i < divisions; i++) {
    const t = -h + (size * i) / divisions

    // +X face (right)
    points.push(h, t, -h, h, t, h)
    points.push(h, -h, t, h, h, t)

    // -X face (left)
    points.push(-h, t, -h, -h, t, h)
    points.push(-h, -h, t, -h, h, t)

    // +Y face (top)
    points.push(t, h, -h, t, h, h)
    points.push(-h, h, t, h, h, t)

    // -Y face (bottom)
    points.push(t, -h, -h, t, -h, h)
    points.push(-h, -h, t, h, -h, t)

    // +Z face (front)
    points.push(t, -h, h, t, h, h)
    points.push(-h, t, h, h, t, h)

    // -Z face (back)
    points.push(t, -h, -h, t, h, -h)
    points.push(-h, t, -h, h, t, -h)
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
  return geo
}

/* ── Create internal cross-section diagonals ──────────── */

function createInternalLines(size: number): THREE.BufferGeometry {
  const h = size / 2
  const points: number[] = []

  // Body diagonals through the center
  points.push(-h, -h, -h, h, h, h)
  points.push(h, -h, -h, -h, h, h)
  points.push(-h, -h, h, h, h, -h)
  points.push(h, -h, h, -h, h, -h)

  // Mid-plane cross-sections
  points.push(-h, 0, -h, h, 0, h)
  points.push(h, 0, -h, -h, 0, h)
  points.push(0, -h, -h, 0, h, h)
  points.push(0, -h, h, 0, h, -h)

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
  return geo
}

/* ── Build wireframe vertex index map ────────────────── */
// Maps each wireframe vertex back to the source box vertex index
// so we can update wireframe positions when the mesh morphs

function buildWireframeMap(
  boxGeo: THREE.BoxGeometry,
): { wireGeo: THREE.BufferGeometry; vertexMap: Uint32Array } {
  const wf = new THREE.WireframeGeometry(boxGeo)
  const wfPos = wf.attributes.position.array as Float32Array
  const boxPos = boxGeo.attributes.position.array as Float32Array

  const vertexMap = new Uint32Array(wfPos.length / 3)

  for (let i = 0; i < wfPos.length; i += 3) {
    const wx = wfPos[i],
      wy = wfPos[i + 1],
      wz = wfPos[i + 2]
    let bestIdx = 0
    let bestDist = Infinity
    for (let j = 0; j < boxPos.length; j += 3) {
      const dx = boxPos[j] - wx,
        dy = boxPos[j + 1] - wy,
        dz = boxPos[j + 2] - wz
      const d = dx * dx + dy * dy + dz * dz
      if (d < bestDist) {
        bestDist = d
        bestIdx = j / 3
      }
    }
    vertexMap[i / 3] = bestIdx
  }

  return { wireGeo: wf, vertexMap }
}

/* ── Generate organic skull/artifact morph targets ───── */

function generateOrganicPositions(positions: Float32Array): Float32Array {
  const organic = new Float32Array(positions.length)

  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]
    const y = positions[i + 1]
    const z = positions[i + 2]

    const len = Math.sqrt(x * x + y * y + z * z) || 1
    const nx = x / len
    const ny = y / len
    const nz = z / len

    const theta = Math.atan2(nz, nx)
    const phi = Math.acos(Math.max(-1, Math.min(1, ny)))

    // --- Base shape ---
    let r = 0.85

    // Vertical elongation
    r += 0.3 * (1.0 - Math.abs(Math.sin(phi)) * 0.4)

    // Cranium bulge at top
    r += 0.45 * Math.exp(-2.5 * phi * phi)

    // --- DRAMATIC crown spikes (very tall, sharp protrusions) ---
    const crownMask = Math.max(0, 1.0 - phi * 1.8)
    r += 1.2 * crownMask * Math.max(0, Math.cos(theta * 3.0))
    r += 0.7 * crownMask * Math.max(0, Math.sin(theta * 5.0 + 0.5))
    r += 0.5 * crownMask * Math.max(0, Math.cos(theta * 7.0 - 0.3))

    // --- Deep eye sockets (very large, deep depressions) ---
    const eyeLTheta = theta + 0.55
    const eyeLPhi = phi - 1.05
    const eyeL = Math.exp(-5.0 * (eyeLTheta * eyeLTheta + eyeLPhi * eyeLPhi))
    r -= 1.0 * eyeL

    const eyeRTheta = theta - 0.55
    const eyeRPhi = phi - 1.05
    const eyeR = Math.exp(-5.0 * (eyeRTheta * eyeRTheta + eyeRPhi * eyeRPhi))
    r -= 1.0 * eyeR

    // Nose bridge ridge
    const noseBridge =
      Math.exp(-10.0 * theta * theta) *
      Math.exp(-6.0 * (phi - 1.05) * (phi - 1.05))
    r += 0.35 * noseBridge

    // --- Cheekbone ridges (prominent lateral flares) ---
    const cheekPhi = Math.exp(-4.0 * (phi - 1.35) * (phi - 1.35))
    r += 0.35 * cheekPhi * Math.abs(Math.cos(theta))

    // --- Jaw narrowing (dramatic taper) ---
    const jawFactor = Math.max(0, (phi - 1.8) / (Math.PI - 1.8))
    r -= 0.7 * jawFactor * jawFactor

    // Chin point
    r +=
      0.2 *
      Math.exp(-8.0 * theta * theta) *
      Math.exp(-3.0 * (phi - 2.5) * (phi - 2.5))

    // --- Central vertical spine ---
    r += 0.15 * Math.exp(-6.0 * theta * theta) * Math.sin(phi * 1.5)

    // --- Temporal ridges ---
    const temporal = Math.exp(-3.0 * (phi - 0.7) * (phi - 0.7))
    r += 0.2 * temporal * Math.abs(Math.sin(theta * 2.0))

    // --- Side flange/wing structures ---
    const sideMask = Math.abs(Math.sin(theta)) * Math.exp(-2.0 * (phi - 0.9) * (phi - 0.9))
    r += 0.4 * sideMask * Math.max(0, Math.cos(phi * 3.0))

    // --- High-frequency surface detail ---
    r += 0.1 * Math.sin(theta * 7.0 + phi * 5.0)
    r += 0.08 * Math.cos(theta * 11.0 - phi * 8.0)
    r += 0.05 * Math.sin(theta * 15.0 + phi * 13.0)
    r += 0.04 * Math.cos(theta * 19.0 + phi * 3.0)

    // --- Lattice perforations ---
    const holePattern = Math.sin(theta * 6.0) * Math.sin(phi * 5.0)
    r += 0.09 * holePattern

    // Scale down to keep organic form fully within camera frustum
    r *= 0.62

    organic[i] = nx * r * len
    organic[i + 1] = ny * r * len
    organic[i + 2] = nz * r * len
  }

  return organic
}

/* ── Generate torus (Pinkall's flat torus) morph targets ── */

function generateTorusPositions(positions: Float32Array): Float32Array {
  const torus = new Float32Array(positions.length)
  const R = 0.8 // major radius
  const r = 0.35 // minor radius

  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]
    const y = positions[i + 1]
    const z = positions[i + 2]

    const len = Math.sqrt(x * x + y * y + z * z) || 1
    const nx = x / len
    const ny = y / len
    const nz = z / len

    // Map sphere direction to (theta, phi) for toroidal parameterization
    const theta = Math.atan2(nz, nx) // around the ring
    const phi = Math.acos(Math.max(-1, Math.min(1, ny))) // along the tube

    // Artistic surface ripples
    const ripple =
      0.04 * Math.sin(theta * 6 + phi * 4) +
      0.03 * Math.cos(theta * 8 - phi * 5) +
      0.02 * Math.sin(theta * 12 + phi * 9)

    const localR = r + ripple

    // Toroidal mapping
    const tx = (R + localR * Math.cos(phi * 2)) * Math.cos(theta)
    const ty = localR * Math.sin(phi * 2)
    const tz = (R + localR * Math.cos(phi * 2)) * Math.sin(theta)

    const scale = 1.35
    torus[i] = tx * scale
    torus[i + 1] = ty * scale
    torus[i + 2] = tz * scale
  }

  return torus
}

/* ── Generate hyperbolic manifold morph targets ──────── */

function generateHyperbolicPositions(positions: Float32Array): Float32Array {
  const hyperbolic = new Float32Array(positions.length)

  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]
    const y = positions[i + 1]
    const z = positions[i + 2]

    const len = Math.sqrt(x * x + y * y + z * z) || 1
    const nx = x / len
    const ny = y / len
    const nz = z / len

    const theta = Math.atan2(nz, nx)
    const phi = Math.acos(Math.max(-1, Math.min(1, ny)))

    // Normalize to [0,1] range for parametric surface
    const u = (theta + Math.PI) / (2 * Math.PI)
    const v = phi / Math.PI

    // Primary saddle surface with multiple saddle points
    const saddle =
      Math.sin(u * 2 * Math.PI) * Math.sin(v * 2 * Math.PI)

    // Secondary frequencies for complexity
    const detail =
      0.3 * Math.sin(u * 4 * Math.PI) * Math.cos(v * 4 * Math.PI) +
      0.15 * Math.cos(u * 6 * Math.PI + v * 2 * Math.PI)

    // Edge tapering to close surface near poles
    const taper = Math.sin(v * Math.PI) // 0 at poles, 1 at equator

    // Radial displacement from saddle shape
    let r = 0.85 + 0.4 * saddle * taper + detail * taper * taper

    // High-frequency surface texture
    r += 0.06 * Math.sin(theta * 9 + phi * 7)
    r += 0.04 * Math.cos(theta * 13 - phi * 11)

    const scale = 1.1
    hyperbolic[i] = nx * r * scale
    hyperbolic[i + 1] = ny * r * scale
    hyperbolic[i + 2] = nz * r * scale
  }

  return hyperbolic
}

/* ── Morphing mesh component ──────────────────────────── */

function MorphingMesh() {
  const meshRef = useRef<THREE.Mesh>(null)
  const edgeRef = useRef<THREE.LineSegments>(null)
  const gridRef = useRef<THREE.LineSegments>(null)
  const internalRef = useRef<THREE.LineSegments>(null)
  const wireRef = useRef<THREE.LineSegments>(null)
  const groupRef = useRef<THREE.Group>(null)

  const SEGMENTS = 16
  const SIZE = 2.2

  const {
    cubePositions,
    morphTargets,
    geometry,
    edgeGeo,
    gridGeo,
    internalGeo,
    wireGeo,
    wireVertexMap,
  } = useMemo(() => {
    const box = new THREE.BoxGeometry(SIZE, SIZE, SIZE, SEGMENTS, SEGMENTS, SEGMENTS)
    const boxPositions = box.attributes.position.array as Float32Array
    const cubePos = new Float32Array(boxPositions)
    const organicPos = generateOrganicPositions(boxPositions)
    const torusPos = generateTorusPositions(boxPositions)
    const hyperbolicPos = generateHyperbolicPositions(boxPositions)
    const geo = box.clone()

    // 12 outer cube edges
    const edges = new THREE.EdgesGeometry(geo, 1)

    // Face grid lines (5 divisions per face)
    const grid = createFaceGridLines(SIZE, 5)

    // Internal cross-section diagonals
    const internal = createInternalLines(SIZE)

    // Dense wireframe (all triangle edges) for organic state
    const { wireGeo: wGeo, vertexMap } = buildWireframeMap(box)

    box.dispose()

    return {
      cubePositions: cubePos,
      morphTargets: [organicPos, torusPos, hyperbolicPos],
      geometry: geo,
      edgeGeo: edges,
      gridGeo: grid,
      internalGeo: internal,
      wireGeo: wGeo,
      wireVertexMap: vertexMap,
    }
  }, [])

  const lerp = useCallback((a: number, b: number, t: number) => a + (b - a) * t, [])

  // Per-geometry vertical shift magnitudes (applied as negative Y)
  // Skull needs big shift (crown spikes), torus/hyperbolic are naturally centered
  const verticalShifts = useMemo(() => [0.85, 0.1, 0.2], [])

  useFrame(({ clock }) => {
    if (!meshRef.current || !edgeRef.current || !groupRef.current) return

    const t = clock.getElapsedTime()

    // 33s total cycle: 3 segments of 11s each
    // Each segment: cube hold (3s) → morph out (2.5s) → geo hold (3s) → morph back (2.5s)
    const SEGMENT_LENGTH = 11
    const TOTAL_CYCLE = SEGMENT_LENGTH * 3 // 33s
    const cycleTime = t % TOTAL_CYCLE
    const segmentIndex = Math.floor(cycleTime / SEGMENT_LENGTH)
    const segmentTime = cycleTime - segmentIndex * SEGMENT_LENGTH

    let morphT: number
    if (segmentTime < 3) {
      // Cube hold
      morphT = 0
    } else if (segmentTime < 5.5) {
      // Morph out to target geometry
      const p = (segmentTime - 3) / 2.5
      morphT = p * p * (3 - 2 * p) // smoothstep
    } else if (segmentTime < 8.5) {
      // Hold at target geometry
      morphT = 1
    } else {
      // Morph back to cube
      const p = 1 - (segmentTime - 8.5) / 2.5
      morphT = p * p * (3 - 2 * p) // smoothstep
    }

    // Select the current morph target based on segment
    const targetPositions = morphTargets[segmentIndex]

    // Morph the halftone mesh positions
    const posAttr = meshRef.current.geometry.attributes.position
    const arr = posAttr.array as Float32Array

    for (let i = 0; i < arr.length; i++) {
      arr[i] = lerp(cubePositions[i], targetPositions[i], morphT)
    }
    posAttr.needsUpdate = true
    meshRef.current.geometry.computeVertexNormals()

    // Update outer edges
    const newEdges = new THREE.EdgesGeometry(meshRef.current.geometry, morphT < 0.5 ? 1 : 20)
    edgeRef.current.geometry.dispose()
    edgeRef.current.geometry = newEdges

    // Update dense wireframe positions from morphed mesh
    if (wireRef.current) {
      const wfPosAttr = wireRef.current.geometry.attributes.position
      const wfArr = wfPosAttr.array as Float32Array

      for (let i = 0; i < wireVertexMap.length; i++) {
        const srcIdx = wireVertexMap[i] * 3
        wfArr[i * 3] = arr[srcIdx]
        wfArr[i * 3 + 1] = arr[srcIdx + 1]
        wfArr[i * 3 + 2] = arr[srcIdx + 2]
      }
      wfPosAttr.needsUpdate = true

      // Fade in dense wireframe during morph
      const wfMat = wireRef.current.material as THREE.LineBasicMaterial
      wfMat.opacity = morphT * 0.55
    }

    // Cube grid lines: fade out during morph
    if (gridRef.current) {
      const mat = gridRef.current.material as THREE.LineBasicMaterial
      mat.opacity = 0.3 * (1 - morphT)
    }
    if (internalRef.current) {
      const mat = internalRef.current.material as THREE.LineBasicMaterial
      mat.opacity = 0.35 * (1 - morphT)
    }

    // Halftone alpha: slightly reduce during organic state so wireframe shows through
    const shaderMat = meshRef.current.material as THREE.ShaderMaterial
    if (shaderMat.uniforms.uAlpha) {
      shaderMat.uniforms.uAlpha.value = 0.85 - morphT * 0.25
    }

    // Very slow rotation — nearly static, isometric angle
    groupRef.current.rotation.y = 0.55 + t * 0.015
    groupRef.current.rotation.x = 0.4
    // Shift down during morph — per-geometry amount
    groupRef.current.position.y = -morphT * verticalShifts[segmentIndex]
  })

  const halftoneUniforms = useMemo(
    () => ({
      uColor: { value: new THREE.Color(0x1b1f3b) },
      uLightDir: { value: new THREE.Vector3(1.2, 1.0, 0.8).normalize() },
      uDotScale: { value: 7.0 },
      uAlpha: { value: 0.85 },
    }),
    [],
  )

  return (
    <group ref={groupRef}>
      {/* Halftone-shaded faces */}
      <mesh ref={meshRef} geometry={geometry}>
        <shaderMaterial
          vertexShader={vertexShader}
          fragmentShader={fragmentShader}
          uniforms={halftoneUniforms}
          transparent
          side={THREE.DoubleSide}
          depthWrite={false}
        />
      </mesh>

      {/* 12 outer cube edges — dark, prominent */}
      <lineSegments ref={edgeRef} geometry={edgeGeo}>
        <lineBasicMaterial color="#14172B" transparent opacity={0.7} linewidth={1} />
      </lineSegments>

      {/* Face subdivision grid lines (cube state) */}
      <lineSegments ref={gridRef} geometry={gridGeo}>
        <lineBasicMaterial
          color="#1B1F3B"
          transparent
          opacity={0.3}
          linewidth={1}
          depthTest={false}
        />
      </lineSegments>

      {/* Internal cross-section diagonals (cube state) */}
      <lineSegments ref={internalRef} geometry={internalGeo}>
        <lineBasicMaterial
          color="#1B1F3B"
          transparent
          opacity={0.35}
          linewidth={1}
          depthTest={false}
        />
      </lineSegments>

      {/* Dense wireframe lattice (organic state) */}
      <lineSegments ref={wireRef} geometry={wireGeo}>
        <lineBasicMaterial
          color="#14172B"
          transparent
          opacity={0}
          linewidth={1}
          depthTest={false}
        />
      </lineSegments>
    </group>
  )
}

/* ── Main scene ───────────────────────────────────────── */

function WireframeScene() {
  return (
    <Canvas
      camera={{ position: [0, 0.3, 6.0], fov: 38 }}
      gl={{ alpha: true, antialias: true }}
      style={{ width: '100%', height: '100%' }}
    >
      <ambientLight intensity={0.3} />
      <directionalLight position={[3, 2.5, 2]} intensity={0.8} />
      <MorphingMesh />
    </Canvas>
  )
}

export default WireframeScene
