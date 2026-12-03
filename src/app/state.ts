import { atom, createStore } from 'jotai'
import { desktop, type Note } from '../desktop'
import { createNotesController, saveErrors, searchQuery, selected } from '../notes/model'

export const screen = atom<'notes' | 'sphere'>('notes')
export const hiddenSaveErrorId = atom((get) => {
  const errors = get(saveErrors)
  if (!errors.size) return null
  const visibleNote = get(screen) === 'notes' ? get(selected) : null
  for (const id of errors.keys()) {
    if (id !== visibleNote) return id
  }
  return null
})
export const hiddenSaveErrorMessage = atom((get) => {
  const id = get(hiddenSaveErrorId)
  return id === null ? null : get(saveErrors).get(id) ?? null
})

export const store = createStore()
export const notes = createNotesController(store, desktop)

export function openNote(note: Note) {
  store.set(searchQuery, '')
  store.set(screen, 'notes')
  notes.created(note)
}
