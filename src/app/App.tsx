import { useLayoutEffect, useRef, type MouseEvent } from 'react'
import { flushSync } from 'react-dom'
import { atom, useAtom, useAtomValue, useSetAtom } from 'jotai'
import { Box, FileText, Monitor, Moon, Sun } from 'lucide-react'
import { NotesScreen } from '../notes/NotesScreen'
import { actionError, closing, focusTitle } from '../notes/model'
import { loadSphere, SphereScreen } from '../sphere/SphereScreen'
import { hiddenSaveErrorId, hiddenSaveErrorMessage, notes, openNote, screen } from './state'

const screens = { notes: 'Заметки', sphere: '3D-сфера' } as const
type Theme = 'system' | 'light' | 'dark'
const themeKey = 'medtestovoe.theme'
const themes = {
  system: { icon: Monitor, label: 'Системная', next: 'dark' },
  dark: { icon: Moon, label: 'Тёмная', next: 'light' },
  light: { icon: Sun, label: 'Светлая', next: 'system' },
} as const

function readTheme(): Theme {
  try {
    const saved = localStorage.getItem(themeKey)
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    return 'system'
  }
  return 'system'
}

const theme = atom<Theme>(readTheme())

function preloadSphere() {
  void loadSphere().catch(() => {
    // SphereScreen reports loading errors when the user opens the scene.
  })
}

export function App() {
  const [active, select] = useAtom(screen)
  const [appearance, setAppearance] = useAtom(theme)
  const [error, setError] = useAtom(actionError)
  const clearFocus = useSetAtom(focusTitle)
  const waiting = useAtomValue(closing)
  const failedNoteId = useAtomValue(hiddenSaveErrorId)
  const failureMessage = useAtomValue(hiddenSaveErrorMessage)
  const switching = useRef(false)
  const { icon: ThemeIcon, label, next } = themes[appearance]
  const themeLabel = `Тема: ${label}. Следующая: ${themes[next].label}`

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = appearance
    try {
      localStorage.setItem(themeKey, appearance)
    } catch {
      // The selected theme still applies for this session.
    }
  }, [appearance])

  function toggleTheme(event: MouseEvent<HTMLButtonElement>) {
    if (switching.current) return
    if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setAppearance(next)
      return
    }

    const button = event.currentTarget.getBoundingClientRect()
    const x = button.left + button.width / 2
    const y = button.top + button.height / 2
    const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y))
    const root = document.documentElement
    root.style.setProperty('--reveal-origin', `${x}px ${y}px`)
    root.style.setProperty('--reveal-radius', `${radius}px`)
    switching.current = true
    const transition = document.startViewTransition(() => {
      flushSync(() => setAppearance(next))
    })
    const finish = () => {
      switching.current = false
      root.style.removeProperty('--reveal-origin')
      root.style.removeProperty('--reveal-radius')
    }
    void transition.ready.catch(() => {})
    void transition.finished.then(finish, finish)
  }

  return (
    <main className="workspace">
      <aside className="app-rail" aria-label="Приложение">
        <nav aria-label="Экраны">
          <button type="button" aria-label={screens.notes} title={screens.notes}
            aria-current={active === 'notes' ? 'page' : undefined}
            onClick={() => select('notes')}><FileText size={19} aria-hidden="true" /></button>
          <button type="button" aria-label={screens.sphere} title={screens.sphere}
            aria-current={active === 'sphere' ? 'page' : undefined}
            onMouseEnter={preloadSphere} onFocus={preloadSphere}
            onClick={() => { clearFocus(null); select('sphere') }}><Box size={19} aria-hidden="true" /></button>
        </nav>
        <button type="button" className="theme-control" aria-label={themeLabel} title={themeLabel} onClick={toggleTheme}>
          <ThemeIcon size={19} aria-hidden="true" />
        </button>
      </aside>
      <div className="workspace-content">
        {waiting && <p className="app-status" role="status">Сохраняем перед закрытием…</p>}
        {error && <div className="app-alert">
          <p role="alert" tabIndex={0}>{error}</p>
          <button type="button" className="quiet-button" onClick={() => setError(null)}>Закрыть сообщение</button>
        </div>}
        {failedNoteId !== null && failureMessage !== null && <div className="app-alert">
          <p role="alert" tabIndex={0}>{failureMessage}</p>
          <button type="button" className="quiet-button"
            onClick={() => { notes.select(failedNoteId); select('notes') }}>Открыть заметку</button>
        </div>}
        {active === 'notes'
          ? <NotesScreen controller={notes} onCreate={() => void notes.create(openNote)} />
          : <div className="sphere-page">
              <SphereScreen />
            </div>}
      </div>
    </main>
  )
}
