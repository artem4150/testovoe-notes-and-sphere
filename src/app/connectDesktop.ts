import { desktop } from '../desktop'
import { ready, saveErrors } from '../notes/model'
import { flushSphereSettings } from '../sphere/settings'
import { notes, openNote, store } from './state'

export async function connectDesktop() {
  let attempt: { id: number; running: boolean } | undefined
  function createFromShortcut(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || !event.ctrlKey || event.metaKey || event.altKey || event.shiftKey
      || (event.code !== 'KeyN' && event.key.toLowerCase() !== 'n')) return
    event.preventDefault()
    if (!event.repeat && !document.querySelector('dialog[open]')) void notes.create(openNote)
  }

  async function saveBeforeClose(request: { id: number; running: boolean }) {
    let saved = true
    store.set(flushSphereSettings)
    try {
      await notes.flushForClose()
    } catch (error) {
      saved = false
      if (store.get(saveErrors).size === 0) notes.report(error)
    }
    try {
      await desktop.completeClose(request.id, saved)
    } catch (error) {
      notes.report(error)
    } finally {
      request.running = false
    }
  }

  const subscriptions = await Promise.allSettled([
    desktop.on('note-created', openNote),
    desktop.on('notes-error', notes.report),
    desktop.on('app-close-requested', ({ attemptId }) => {
      if (attempt?.id === attemptId && attempt.running) return
      attempt = { id: attemptId, running: true }
      void saveBeforeClose(attempt)
    }),
    desktop.on('app-close-cancelled', ({ attemptId }) => {
      if (attempt?.id === attemptId) {
        attempt = undefined
        notes.resume()
      }
    }),
  ])
  const unlisten = subscriptions.flatMap((result) => result.status === 'fulfilled' ? [result.value] : [])
  const failed = subscriptions.find((result) => result.status === 'rejected')
  if (failed?.status === 'rejected') {
    unlisten.forEach((remove) => remove())
    throw failed.reason
  }
  window.addEventListener('pagehide', () => {
    store.set(flushSphereSettings)
    unlisten.forEach((remove) => remove())
    window.removeEventListener('keydown', createFromShortcut, true)
  }, { once: true })
  await desktop.ready()
  // Windows routes Ctrl+N through the focused WebView2 instead of the native menu.
  if (navigator.platform.startsWith('Win')) window.addEventListener('keydown', createFromShortcut, true)
  store.set(ready, true)
  void notes.load()
}
