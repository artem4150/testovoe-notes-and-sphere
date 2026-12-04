import { atom, createStore } from 'jotai'
import type { Note } from '../desktop'

export type NotesApi = {
  getNotes(): Promise<Note[]>
  createNote(): Promise<Note>
  updateNote(id: string, title: string, body: string): Promise<Note>
  deleteNote(id: string): Promise<void>
}

type Fields = Pick<Note, 'title' | 'body'>
type Draft = Fields & { revision: number }
type Store = ReturnType<typeof createStore>

export const confirmedNotes = atom<Note[]>([])
export const drafts = atom(new Map<string, Draft>())
export const saveErrors = atom(new Map<string, string>())
export const saving = atom(new Set<string>())
export const deleting = atom(new Set<string>())
export const selected = atom<string | null>(null)
export const searchQuery = atom('')
export const focusTitle = atom<string | null>(null)
export const ready = atom(false)
export const closing = atom(false)
export const creating = atom(false)
export const loading = atom(false)
export const loadError = atom<string | null>(null)
export const actionError = atom<string | null>(null)

function errorMessage(error: unknown) {
  if (typeof error === 'object' && error && 'message' in error && typeof error.message === 'string') {
    return error.message
  }
  if (typeof error === 'string' && error.trim()) return error
  return 'Не удалось выполнить операцию с заметками.'
}

function mapValue<T>(current: Map<string, T>, id: string, value: T | undefined) {
  if (value === undefined ? !current.has(id) : Object.is(current.get(id), value)) return current
  const next = new Map(current)
  if (value === undefined) next.delete(id)
  else next.set(id, value)
  return next
}

function setValue(current: Set<string>, id: string, value: boolean) {
  const next = new Set(current)
  if (value) next.add(id)
  else next.delete(id)
  return next
}

export function createNotesController(store: Store, api: NotesApi, debounce = 450) {
  const writes = new Map<string, Promise<void>>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const mutations = new Set<Promise<void>>()
  let version = 0
  let listInFlight = false
  let lastRevision = 0

  function report(error: unknown) {
    store.set(actionError, errorMessage(error))
  }

  function select(id: string | null) {
    store.set(focusTitle, null)
    store.set(selected, id)
  }

  async function load() {
    if (listInFlight) return
    listInFlight = true
    try {
      store.set(loading, true)
      store.set(loadError, null)
      let snapshotVersion: number
      do {
        snapshotVersion = version
        const result = await api.getNotes().then(
          (notes) => ({ notes }),
          (error: unknown) => ({ error }),
        )
        if (snapshotVersion !== version) continue

        if ('notes' in result) {
          store.set(confirmedNotes, result.notes)
          if (store.get(selected) === null) select(result.notes[0]?.id ?? null)
        } else {
          store.set(loadError, errorMessage(result.error))
        }
      } while (snapshotVersion !== version)
    } finally {
      listInFlight = false
      store.set(loading, false)
    }
  }

  function stopTimer(id: string) {
    clearTimeout(timers.get(id))
    timers.delete(id)
  }

  async function writeDrafts(id: string) {
    let draft = store.get(drafts).get(id)
    while (draft && !store.get(deleting).has(id)) {
      try {
        const note = await api.updateNote(id, draft.title, draft.body)
        version += 1
        store.set(confirmedNotes, (items) => items.map((item) => item.id === id ? note : item))
        const latest = store.get(drafts).get(id)
        if (latest?.revision === draft.revision) {
          store.set(drafts, (current) => mapValue(current, id, undefined))
        }
        store.set(saveErrors, (current) => mapValue(current, id, undefined))
      } catch (error) {
        store.set(saveErrors, (current) => mapValue(current, id, errorMessage(error)))
        throw error
      }
      draft = store.get(drafts).get(id)
    }
  }

  function drain(id: string) {
    stopTimer(id)
    const active = writes.get(id)
    if (active) return active
    if (!store.get(drafts).has(id) || store.get(deleting).has(id)) return Promise.resolve()
    store.set(saving, (current) => setValue(current, id, true))
    store.set(saveErrors, (current) => mapValue(current, id, undefined))
    const write = writeDrafts(id).finally(() => {
      writes.delete(id)
      store.set(saving, (current) => setValue(current, id, false))
    })
    writes.set(id, write)
    return write
  }

  function schedule(id: string) {
    stopTimer(id)
    if (writes.has(id) || store.get(closing) || store.get(deleting).has(id)) return
    timers.set(id, setTimeout(() => { void drain(id).catch(() => undefined) }, debounce))
  }

  function edit(id: string, field: keyof Fields, value: string) {
    if (store.get(closing) || store.get(deleting).has(id)) return
    const previous = store.get(drafts).get(id) ?? store.get(confirmedNotes).find((note) => note.id === id)
    if (!previous || previous[field] === value) return
    const next = { title: previous.title, body: previous.body, [field]: value, revision: ++lastRevision }
    store.set(drafts, (current) => mapValue(current, id, next))
    store.set(saveErrors, (current) => mapValue(current, id, undefined))
    schedule(id)
  }

  function created(note: Note) {
    version += 1
    store.set(confirmedNotes, (items) => [note, ...items.filter((item) => item.id !== note.id)])
    if (!store.get(closing)) store.set(actionError, null)
    select(note.id)
    store.set(focusTitle, note.id)
    void load()
  }

  function track(work: Promise<void>) {
    mutations.add(work)
    return work.catch(report).finally(() => { mutations.delete(work) })
  }

  function create(onCreated: (note: Note) => void) {
    if (!store.get(ready) || store.get(closing) || store.get(creating)) return
    store.set(creating, true)
    store.set(actionError, null)
    return track(api.createNote().then(onCreated).finally(() => store.set(creating, false)))
  }

  function remove(id: string) {
    if (!store.get(ready) || store.get(closing) || store.get(deleting).has(id)) return
    store.set(actionError, null)
    store.set(deleting, (current) => setValue(current, id, true))
    stopTimer(id)
    const work = async () => {
      try {
        await writes.get(id)?.catch(() => undefined)
        await api.deleteNote(id)
        version += 1
        const items = store.get(confirmedNotes)
        const index = items.findIndex((note) => note.id === id)
        const next = items.filter((note) => note.id !== id)
        store.set(confirmedNotes, next)
        store.set(drafts, (current) => mapValue(current, id, undefined))
        store.set(saveErrors, (current) => mapValue(current, id, undefined))
        if (store.get(selected) === id) select(next[index]?.id ?? next.at(-1)?.id ?? null)
      } finally {
        store.set(deleting, (current) => setValue(current, id, false))
        if (store.get(drafts).has(id) && !store.get(saveErrors).has(id)) schedule(id)
      }
    }
    return track(work())
  }

  async function flushForClose() {
    store.set(closing, true)
    for (const id of timers.keys()) stopTimer(id)
    const activeWrites = [...writes]
    const [active, pending] = await Promise.all([
      Promise.allSettled(activeWrites.map(([, write]) => write)),
      Promise.allSettled(mutations),
    ])
    const remainingDrafts = store.get(drafts)
    const failedMutation = pending.find((result) => result.status === 'rejected')
    // A successful deletion clears the draft even if its earlier write failed.
    const failedWrite = active.find((result, index) =>
      result.status === 'rejected' && remainingDrafts.has(activeWrites[index][0]),
    )
    const failure = failedMutation ?? failedWrite
    if (failure?.status === 'rejected') throw failure.reason
    const unsaved = await Promise.allSettled([...remainingDrafts.keys()].map(drain))
    const failed = unsaved.find((result) => result.status === 'rejected')
    if (failed?.status === 'rejected') throw failed.reason
  }

  function resume() {
    store.set(closing, false)
    for (const id of store.get(drafts).keys()) {
      if (!store.get(saveErrors).has(id)) schedule(id)
    }
  }

  function retry(id: string) {
    if (!store.get(closing)) void drain(id).catch(() => undefined)
  }

  return { created, create, edit, flushForClose, load, remove, report, resume, retry, select }
}

export type NotesController = ReturnType<typeof createNotesController>
