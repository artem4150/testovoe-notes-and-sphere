import { useLayoutEffect, useRef, useState } from 'react'
import { atom, useAtom, useAtomValue } from 'jotai'
import { Trash2 } from 'lucide-react'
import type { Note } from '../desktop'
import { updatedLabel } from './format'
import { closing, deleting, drafts, focusTitle, saveErrors, saving, type NotesController } from './model'

const skipDeleteConfirmationKey = 'medtestovoe.skip-delete-confirmation'
const skipDeleteConfirmation = atom(readDeletePreference())

function readDeletePreference() {
  try {
    return localStorage.getItem(skipDeleteConfirmationKey) === 'true'
  } catch {
    return false
  }
}

export function NoteEditor({ note, controller }: { note: Note; controller: NotesController }) {
  const draft = useAtomValue(drafts).get(note.id)
  const failure = useAtomValue(saveErrors).get(note.id)
  const isSaving = useAtomValue(saving).has(note.id)
  const isDeleting = useAtomValue(deleting).has(note.id)
  const isClosing = useAtomValue(closing)
  const [requestFocus, setRequestFocus] = useAtom(focusTitle)
  const [skipConfirmation, setSkipConfirmation] = useAtom(skipDeleteConfirmation)
  const [rememberChoice, setRememberChoice] = useState(false)
  const titleRef = useRef<HTMLInputElement>(null)
  const deleteDialog = useRef<HTMLDialogElement>(null)
  const cancelDeleteButton = useRef<HTMLButtonElement>(null)
  const disabled = isClosing || isDeleting
  const updated = new Date(note.updatedAt)

  useLayoutEffect(() => {
    if (requestFocus === note.id && !disabled && titleRef.current) {
      titleRef.current.focus()
      setRequestFocus(null)
    }
  }, [requestFocus, note.id, setRequestFocus, disabled])

  function requestDelete() {
    if (skipConfirmation) {
      void controller.remove(note.id)
      return
    }

    setRememberChoice(false)
    deleteDialog.current?.showModal()
    cancelDeleteButton.current?.focus()
  }

  function confirmDelete() {
    if (disabled) return
    deleteDialog.current?.close()
    if (rememberChoice) {
      setSkipConfirmation(true)
      try {
        localStorage.setItem(skipDeleteConfirmationKey, 'true')
      } catch {
        // The preference still applies for this session.
      }
    }
    void controller.remove(note.id)
  }

  return (
    <section className="note-editor" aria-label="Редактор заметки">
      <header className="editor-bar">
        <div className="editor-heading">
          <input ref={titleRef} aria-label="Заголовок" className="note-title" placeholder="Без заголовка"
            value={draft?.title ?? note.title} readOnly={disabled}
            onChange={(event) => controller.edit(note.id, 'title', event.currentTarget.value)} />
          {Number.isFinite(updated.getTime()) && <time dateTime={note.updatedAt}>Обновлено: {updatedLabel(updated).toLocaleLowerCase('ru')}</time>}
        </div>
        <div className="editor-actions">
          <span className={failure ? 'save-state save-failed' : 'save-state'} role="status">
            {isDeleting ? 'Удаляем…' : failure ? 'Ошибка сохранения' : isSaving ? 'Сохранение…' : draft ? 'Есть несохранённые правки' : 'Сохранено'}
          </span>
          <button type="button" className="quiet-button delete-note" aria-label="Удалить заметку" title="Удалить заметку"
            disabled={disabled} onClick={requestDelete}><Trash2 size={17} aria-hidden="true" /></button>
        </div>
      </header>
      {failure && <div className="save-error">
        <p role="alert" tabIndex={0}>{failure}</p>
        <button type="button" className="quiet-button" disabled={disabled} onClick={() => controller.retry(note.id)}>Повторить сохранение</button>
      </div>}
      <div className="writing-area">
        <textarea aria-label="Текст заметки" className="note-body" placeholder="Начните писать…"
          value={draft?.body ?? note.body} readOnly={disabled}
          onChange={(event) => controller.edit(note.id, 'body', event.currentTarget.value)} />
      </div>
      <dialog ref={deleteDialog} className="delete-dialog" aria-labelledby="delete-title" aria-describedby="delete-description">
        <h2 id="delete-title">Удалить заметку?</h2>
        <p id="delete-description">Заметка «{(draft?.title ?? note.title).trim() || 'Без заголовка'}» будет удалена без возможности восстановления.</p>
        <label className="delete-preference">
          <input type="checkbox" checked={rememberChoice}
            onChange={(event) => setRememberChoice(event.currentTarget.checked)} />
          Больше не спрашивать
        </label>
        <div className="delete-actions">
          <button ref={cancelDeleteButton} type="button" className="quiet-button"
            onClick={() => deleteDialog.current?.close()}>Отмена</button>
          <button type="button" className="danger-button" disabled={disabled} onClick={confirmDelete}>Удалить</button>
        </div>
      </dialog>
    </section>
  )
}
