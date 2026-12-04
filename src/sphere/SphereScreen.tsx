import { useAtom, useAtomValue, useStore } from 'jotai'
import { useCallback, useEffect, useState } from 'react'
import { Palette } from 'lucide-react'
import type { SphereFrameStatus } from './scene'
import { maxSphereSize, minSphereSize, sizeToStep, sphereSettings, sphereStorageError, stepToSize } from './settings'

const colors = [
  ['Жемчужный', '#e3e3e3'], ['Светло-серый', '#c8c8c8'], ['Каменный', '#a6a6a6'],
  ['Серебристый', '#84888d'], ['Графитовый', '#4b4d50'], ['Серо-синий', '#77828d'],
]

const scaleLabel = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })

export function loadSphere() {
  return import('./scene')
}

function SceneLoading() {
  const [showIndicator, setShowIndicator] = useState(false)

  useEffect(() => {
    const timer = setTimeout(() => setShowIndicator(true), 450)
    return () => clearTimeout(timer)
  }, [])

  return showIndicator ? <p className="scene-loading" role="status">Загружаем 3D-сцену…</p> : null
}

export function SphereScreen() {
  const store = useStore()
  const [settings, change] = useAtom(sphereSettings)
  const storageError = useAtomValue(sphereStorageError)
  const [sceneStatus, setSceneStatus] = useState<SphereFrameStatus>('loading')
  const [sceneAttempt, setSceneAttempt] = useState(0)
  const formattedSize = `${scaleLabel.format(settings.size)}×`

  const attachCanvas = useCallback((canvas: HTMLCanvasElement | null) => {
    if (!canvas) return
    let detached = false
    let dispose: (() => void) | undefined

    void loadSphere().then(({ mountSphere }) => {
      if (!detached) dispose = mountSphere(canvas, store, setSceneStatus)
    }).catch(() => {
      if (!detached) setSceneStatus('failed')
    })

    return () => {
      detached = true
      dispose?.()
    }
  }, [store])

  return (
    <section className="sphere-screen" aria-labelledby="sphere-title">
      <h1 id="sphere-title" className="visually-hidden">3D-сфера</h1>
      <div className="sphere-layout">
        <div className="sphere-viewport">
          <canvas key={sceneAttempt} ref={attachCanvas} inert={sceneStatus !== 'ready'}
            tabIndex={0} aria-label="Область 3D-сцены. Перетаскивание поворачивает камеру, колесо меняет размер сферы." />
          <div className="sphere-scene-status" data-status={sceneStatus}>
            {sceneStatus === 'loading' && <SceneLoading />}
            {sceneStatus === 'failed' && <>
              <p role="alert">Не удалось отрисовать 3D-сцену.</p>
              <button type="button" className="quiet-button" onClick={() => {
                setSceneStatus('loading')
                setSceneAttempt((attempt) => attempt + 1)
              }}>
                Повторить запуск
              </button>
            </>}
          </div>
        </div>
        <aside className="sphere-settings" aria-labelledby="sphere-settings-title">
          <h2 id="sphere-settings-title">Параметры сферы</h2>
          <fieldset className="sphere-color">
            <legend>Цвет</legend>
            <div className="sphere-palette">
              {colors.map(([name, color]) => <button key={color} type="button" className="sphere-swatch"
                style={{ backgroundColor: color }} title={name} aria-label={name}
                aria-pressed={settings.color.toLowerCase() === color} onClick={() => change({ color })} />)}
              <label className="sphere-color-picker" title="Выбрать цвет">
                <Palette size={17} aria-hidden="true" />
                <input type="color" aria-label="Выбрать цвет" value={settings.color}
                  onChange={(event) => change({ color: event.currentTarget.value })} />
              </label>
            </div>
          </fieldset>
          <label className="sphere-size">
            <span>Размер <output>{formattedSize}</output></span>
            <input
              type="range"
              min={sizeToStep(minSphereSize)}
              max={sizeToStep(maxSphereSize)}
              step={1}
              value={sizeToStep(settings.size)}
              aria-valuetext={formattedSize}
              onChange={(event) => change({ size: stepToSize(event.currentTarget.valueAsNumber) })}
            />
            <span className="sphere-scale" aria-hidden="true">
              <span>0.5×</span><span>1×</span><span>2×</span>
            </span>
          </label>
          <label className="sphere-rotation">
            <input
              type="checkbox"
              checked={settings.autoRotate}
              onChange={(event) => change({ autoRotate: event.currentTarget.checked })}
            />
            Автовращение
          </label>
          {storageError && <p role="status">Настройки изменены, но не сохранятся после выхода.</p>}
        </aside>
      </div>
    </section>
  )
}
