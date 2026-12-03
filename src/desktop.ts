import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

export interface Note {
  id: string
  title: string
  body: string
  updatedAt: string
}

export interface NotesError {
  code: string
  message: string
}

interface DesktopEvents {
  'note-created': Note
  'notes-error': NotesError
  'app-close-requested': { attemptId: number }
  'app-close-cancelled': { attemptId: number }
}

export const desktop = {
  available: isTauri,
  ready: () => invoke<void>('frontend_ready'),
  completeClose: (attemptId: number, saved: boolean) =>
    invoke<void>('complete_close', { attemptId, saved }),
  getNotes: () => invoke<Note[]>('get_notes'),
  createNote: () => invoke<Note>('create_note'),
  updateNote: (noteId: string, title: string, body: string) =>
    invoke<Note>('update_note', { noteId, title, body }),
  deleteNote: (noteId: string) => invoke<void>('delete_note', { noteId }),
  on: <Name extends keyof DesktopEvents>(
    event: Name,
    handler: (payload: DesktopEvents[Name]) => void,
  ) => listen<DesktopEvents[Name]>(event, ({ payload }) => handler(payload)),
}
