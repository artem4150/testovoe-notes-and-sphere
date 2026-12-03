import { desktop } from '../desktop'
import { ready, saveErrors } from '../notes/model'
import { notes, openNote, store } from './state'

export async function connectDesktop() {
  let attempt: number | null = null
  function createFromShortcut(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || !event.ctrlKey || event.metaKey || event.altKey || event.shiftKey
      || (event.code !== 'KeyN' && event.key.toLowerCase() !== 'n')) return
    event.preventDefault()
    if (!event.repeat && !document.querySelector('dialog[open]')) void notes.create(openNote)
  }

  async function saveBeforeClose(attemptId: number) {
    let saved = true
    try {
      await notes.flushForClose()
    } catch (error) {
      saved = false
      if (store.get(saveErrors).size === 0) notes.report(error)
    }
    try {
      await desktop.completeClose(attemptId, saved)
    } catch (error) {
      attempt = null
      notes.report(error)
      notes.resume()
    }
  }

  const subscriptions = await Promise.allSettled([
    desktop.on('note-created', openNote),
    desktop.on('notes-error', notes.report),
    desktop.on('app-close-requested', ({ attemptId }) => {
      attempt = attemptId
      void saveBeforeClose(attemptId)
    }),
    desktop.on('app-close-cancelled', ({ attemptId }) => {
      if (attempt === attemptId) {
        attempt = null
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
    unlisten.forEach((remove) => remove())
    window.removeEventListener('keydown', createFromShortcut, true)
  }, { once: true })
  await desktop.ready()
  // Windows routes Ctrl+N through the focused WebView2 instead of the native menu.
  if (navigator.platform.startsWith('Win')) window.addEventListener('keydown', createFromShortcut, true)
  store.set(ready, true)
  void notes.load()
}
