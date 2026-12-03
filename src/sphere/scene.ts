import { VertexBuffer } from '@babylonjs/core/Buffers/buffer'
import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera'
import { Engine } from '@babylonjs/core/Engines/engine'
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight'
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight'
import { PointLight } from '@babylonjs/core/Lights/pointLight'
import { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator'
import { ImageProcessingConfiguration } from '@babylonjs/core/Materials/imageProcessingConfiguration'
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial'
import { FloatingOriginCurrentScene } from '@babylonjs/core/Materials/floatingOriginMatrixOverrides'
import { RenderTargetTexture } from '@babylonjs/core/Materials/Textures/renderTargetTexture'
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { CreateGround } from '@babylonjs/core/Meshes/Builders/groundBuilder'
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import { Scene } from '@babylonjs/core/scene'
import type { useStore } from 'jotai'
import { sizeToStep, sphereSettings, stepToSize } from './settings'

const initialCameraRadius = 4.35
const wheelPixelsPerStep = 40
const rotationRadiansPerSecond = 0.85

function addCeramicVariation(sphere: Mesh) {
  const positions = sphere.getVerticesData(VertexBuffer.PositionKind)
  if (!positions) return

  // An off-axis band in object space makes the rotation readable without moving the lights.
  const colors = new Float32Array(positions.length / 3 * 4)
  for (let position = 0, color = 0; position < positions.length; position += 3, color += 4) {
    const x = positions[position]
    const y = positions[position + 1]
    const z = positions[position + 2]
    const height = 0.62 * x + 0.73 * y + 0.24 * z
    const distance = Math.abs(height - 0.16)
    const edge = Math.min(1, Math.max(0, (distance - 0.095) / 0.045))
    const glaze = 1 - edge * edge * (3 - 2 * edge)
    const grain = 0.008 * Math.cos(11 * x + 7 * y) * Math.sin(12 * z - 8 * y)
    const tone = 0.98 - 0.34 * glaze + grain
    colors[color] = colors[color + 1] = colors[color + 2] = tone
    colors[color + 3] = 1
  }
  sphere.setVerticesData(VertexBuffer.ColorKind, colors)
}

function createStudio(scene: Scene) {
  const sphere = CreateSphere('sphere', { diameter: 2, segments: 72 }, scene)
  const ceramic = new PBRMaterial('satin-ceramic', scene)
  ceramic.metallic = 0
  ceramic.roughness = 0.33
  sphere.material = ceramic
  sphere.rotation.x = 0.21
  addCeramicVariation(sphere)

  const floor = CreateGround('studio-floor', { width: 120, height: 120 }, scene)
  const matte = new PBRMaterial('matte-floor', scene)
  matte.albedoColor = Color3.FromHexString('#e1e2e4').toLinearSpace()
  matte.metallic = 0
  matte.roughness = 1
  floor.material = matte
  floor.receiveShadows = true

  const keyPosition = new Vector3(-2.8, 7, -3.4)
  const key = new DirectionalLight('studio-key', keyPosition.negate().normalize(), scene)
  key.position = keyPosition
  key.intensity = 1.65
  key.shadowFrustumSize = 12
  key.shadowMinZ = 0.5
  key.shadowMaxZ = 24

  const fill = new HemisphericLight('studio-fill', Vector3.Up(), scene)
  fill.intensity = 0.42
  fill.groundColor = Color3.FromHexString('#666c73')

  const rim = new PointLight('studio-rim', new Vector3(3, 4, 4), scene)
  rim.intensity = 3.2
  rim.range = 14
  rim.diffuse = Color3.FromHexString('#e7efff')

  const shadows = new ShadowGenerator(1024, key)
  shadows.useContactHardeningShadow = true
  shadows.contactHardeningLightSizeUVRatio = 0.075
  shadows.filteringQuality = ShadowGenerator.QUALITY_MEDIUM
  shadows.normalBias = 0.016
  shadows.addShadowCaster(sphere)

  const shadowMap = shadows.getShadowMap()
  if (shadowMap) shadowMap.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE
  return { sphere, ceramic, shadowMap }
}

export type SphereFrameStatus = 'loading' | 'ready' | 'failed'

export function mountSphere(
  canvas: HTMLCanvasElement,
  store: ReturnType<typeof useStore>,
  onStatus: (status: SphereFrameStatus) => void,
) {
  if (!Engine.IsSupported) throw new Error('В этом окне недоступен WebGL.')
  const engine = new Engine(canvas, true, undefined, true)
  const page = canvas.ownerDocument
  let scene: Scene | undefined
  let camera: ArcRotateCamera | undefined
  let observer: ResizeObserver | undefined
  let unsubscribe: (() => void) | undefined
  let disposed = false
  let wheelRemainder = 0
  let skipRotationFrame = false
  let needsRender = true
  let firstFramePending = true
  let readyToRender = false
  let firstFrameTimer: ReturnType<typeof setTimeout> | undefined

  function resetRotationClock() {
    skipRotationFrame = true
    needsRender = true
    trackFirstFrame()
  }

  function trackFirstFrame() {
    clearTimeout(firstFrameTimer)
    if (firstFramePending && page.visibilityState === 'visible') {
      firstFrameTimer = setTimeout(fail, 12_000)
    }
  }

  function fail() {
    if (disposed) return
    dispose()
    onStatus('failed')
  }

  function resizeWithWheel(event: WheelEvent) {
    if (!event.deltaY) return
    event.preventDefault()

    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? wheelPixelsPerStep
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? Math.max(canvas.clientHeight, wheelPixelsPerStep) : 1
    wheelRemainder += event.deltaY * unit
    const steps = Math.trunc(wheelRemainder / wheelPixelsPerStep)
    if (!steps) return
    wheelRemainder -= steps * wheelPixelsPerStep

    const { size } = store.get(sphereSettings)
    const nextSize = stepToSize(sizeToStep(size) - steps)
    if (nextSize !== size) store.set(sphereSettings, { size: nextSize })
  }

  function dispose() {
    if (disposed) return
    disposed = true
    clearTimeout(firstFrameTimer)
    engine.stopRenderLoop()
    unsubscribe?.()
    observer?.disconnect()
    canvas.removeEventListener('wheel', resizeWithWheel)
    page.removeEventListener('visibilitychange', resetRotationClock)
    camera?.detachControl()
    scene?.dispose()
    engine.dispose()
  }

  try {
    const activeScene = new Scene(engine)
    scene = activeScene
    activeScene.clearColor = new Color4(0.79, 0.80, 0.81, 1)
    activeScene.imageProcessingConfiguration.toneMappingEnabled = true
    activeScene.imageProcessingConfiguration.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES
    const { sphere, ceramic, shadowMap } = createStudio(activeScene)

    const orbit = new ArcRotateCamera('orbit', -Math.PI / 2.7, 0.94, initialCameraRadius, Vector3.Zero(), activeScene)
    camera = orbit
    orbit.lowerRadiusLimit = 3.4
    orbit.upperRadiusLimit = 12
    orbit.lowerBetaLimit = 0.24
    orbit.upperBetaLimit = 1.06
    orbit.inputs.removeByType('ArcRotateCameraMouseWheelInput')
    orbit.panningSensibility = 0
    orbit.attachControl(canvas, false)

    let autoRotate = false
    let appliedColor: string | undefined
    function applySettings() {
      if (disposed) return
      const settings = store.get(sphereSettings)
      if (appliedColor !== settings.color) {
        appliedColor = settings.color
        ceramic.albedoColor = Color3.FromHexString(settings.color).toLinearSpace()
      }
      if (sphere.position.y !== settings.size) {
        sphere.scaling.setAll(settings.size)
        sphere.position.y = settings.size
        orbit.target.y = settings.size * 0.82
        orbit.radius = initialCameraRadius * Math.sqrt(Math.max(1, settings.size))
        shadowMap?.resetRefreshCounter()
      }
      needsRender = true
      if (autoRotate !== settings.autoRotate) {
        autoRotate = settings.autoRotate
        resetRotationClock()
      }
    }

    function resize() {
      if (disposed || canvas.clientWidth === 0 || canvas.clientHeight === 0) return
      orbit.fovMode = canvas.clientWidth < canvas.clientHeight
        ? ArcRotateCamera.FOVMODE_HORIZONTAL_FIXED : ArcRotateCamera.FOVMODE_VERTICAL_FIXED
      engine.resize()
      needsRender = true
    }

    function refreshResources() {
      if (disposed) return
      shadowMap?.resetRefreshCounter()
      readyToRender = true
      resetRotationClock()
    }

    applySettings()
    unsubscribe = store.sub(sphereSettings, applySettings)
    observer = new ResizeObserver(resize)
    observer.observe(canvas)
    canvas.addEventListener('wheel', resizeWithWheel, { passive: false })
    page.addEventListener('visibilitychange', resetRotationClock)
    resize()
    trackFirstFrame()
    activeScene.executeWhenReady(refreshResources, true)
    engine.onContextLostObservable.add(() => {
      readyToRender = false
      firstFramePending = true
      onStatus('loading')
      trackFirstFrame()
    })
    engine.onContextRestoredObservable.add(() => {
      readyToRender = false
      resize()
      activeScene.executeWhenReady(refreshResources, true)
    })

    let drewSphere = false
    sphere.onAfterRenderObservable.add(() => {
      if (engine.currentRenderPassId === orbit.renderPassId) drewSphere = true
    })
    let renderedAlpha = orbit.alpha
    let renderedBeta = orbit.beta
    let renderedRadius = orbit.radius
    engine.runRenderLoop(() => {
      if (disposed || !readyToRender || page.visibilityState !== 'visible'
        || canvas.clientWidth === 0 || canvas.clientHeight === 0) return
      // Camera.update() runs inside render before drawing. Poll inputs on idle frames
      // so keyboard and pointer input can wake the scene without a second update.
      if (!firstFramePending && !autoRotate && !needsRender) {
        orbit.update()
        if (renderedAlpha === orbit.alpha && renderedBeta === orbit.beta && renderedRadius === orbit.radius) return
        render(false)
        return
      }
      // The first frame after resuming can include time spent in the background.
      if (autoRotate && !skipRotationFrame) {
        sphere.rotation.y += rotationRadiansPerSecond * engine.getDeltaTime() / 1000
      }
      skipRotationFrame = false
      render(true)
    })

    function render(updateCamera: boolean) {
      needsRender = false
      // Babylon installs scene-bound floating-origin state even when the feature is disabled.
      const { getScene, eyeAtCamera } = FloatingOriginCurrentScene
      try {
        drewSphere = false
        activeScene.render(updateCamera)
        renderedAlpha = orbit.alpha
        renderedBeta = orbit.beta
        renderedRadius = orbit.radius
      } catch {
        fail()
        return
      } finally {
        FloatingOriginCurrentScene.getScene = getScene
        FloatingOriginCurrentScene.eyeAtCamera = eyeAtCamera
      }
      if (firstFramePending && drewSphere) {
        firstFramePending = false
        clearTimeout(firstFrameTimer)
        onStatus('ready')
      }
    }
  } catch (error) {
    dispose()
    throw error
  }

  return dispose
}
