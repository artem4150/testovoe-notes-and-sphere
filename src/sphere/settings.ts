import { atom } from 'jotai'

interface SphereSettings {
  color: string
  size: number
  autoRotate: boolean
}

export const minSphereSize = 0.5
export const maxSphereSize = 2
const scaleSteps = 20

export function sizeToStep(size: number) {
  return Math.round(Math.log2(size) * scaleSteps)
}

export function stepToSize(step: number) {
  return Math.max(minSphereSize, Math.min(maxSphereSize, 2 ** (step / scaleSteps)))
}

const storageKey = 'medtestovoe.sphere-settings.v1'
const defaults: SphereSettings = { color: '#c8c8c8', size: 1, autoRotate: true }

function readSettings(): SphereSettings {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? 'null')
    if (typeof saved !== 'object' || saved === null) return defaults

    return {
      color: 'color' in saved && typeof saved.color === 'string' && /^#[\da-f]{6}$/i.test(saved.color)
        ? saved.color : defaults.color,
      size: 'size' in saved && typeof saved.size === 'number' && Number.isFinite(saved.size)
        && saved.size >= minSphereSize && saved.size <= maxSphereSize ? saved.size : defaults.size,
      autoRotate: 'autoRotate' in saved && typeof saved.autoRotate === 'boolean'
        ? saved.autoRotate : defaults.autoRotate,
    }
  } catch {
    return defaults
  }
}

const settings = atom(readSettings())
export const sphereStorageError = atom(false)
let pendingSave: ReturnType<typeof setTimeout> | undefined

export const flushSphereSettings = atom(null, (get, set) => {
  if (pendingSave === undefined && !get(sphereStorageError)) return
  clearTimeout(pendingSave)
  pendingSave = undefined
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(get(settings)))
    set(sphereStorageError, false)
  } catch {
    set(sphereStorageError, true)
  }
})

export const sphereSettings = atom(
  (get) => get(settings),
  (get, set, patch: Partial<SphereSettings>) => {
    const current = get(settings)
    const next = { ...current, ...patch }
    const changed = next.color !== current.color || next.size !== current.size || next.autoRotate !== current.autoRotate
    if (!changed && !get(sphereStorageError)) return
    if (changed) set(settings, next)
    clearTimeout(pendingSave)
    pendingSave = setTimeout(() => set(flushSphereSettings), 150)
  },
)
