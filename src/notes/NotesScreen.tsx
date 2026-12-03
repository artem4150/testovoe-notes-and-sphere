import { memo, useLayoutEffect, useRef } from 'react'
import { useAtom, useAtomValue } from 'jotai'
import { Plus, Search } from 'lucide-react'
import { updatedLabel } from './format'
import { NoteEditor } from './NoteEditor'
import {
  closing, confirmedNotes, creating, drafts, loadError, loading,
  ready, saveErrors, searchQuery, selected, type NotesController,
} from './model'

const NoteSummary = memo(function NoteSummary({ body, failed }: { body: string; failed: boolean }) {
  return <span className="note-row-summary">
    {failed ? <span className="note-error-mark">Ошибка сохранения</span> : body.trim().replace(/\s+/g, ' ') || 'Пустая заметка'}
  </span>
})

export function NotesScreen({ controller, onCreate }: { controller: NotesController; onCreate: () => void }) {
  const notes = useAtomValue(confirmedNotes)
  const draftById = useAtomValue(drafts)
  const errors = useAtomValue(saveErrors)
  const selectedId = useAtomValue(selected)
  const connected = useAtomValue(ready)
  const isClosing = useAtomValue(closing)
  const isCreating = useAtomValue(creating)
  const isLoading = useAtomValue(loading)
  const failure = useAtomValue(loadError)
  const [query, setQuery] = useAtom(searchQuery)
  const listRef = useRef<HTMLUListElement>(null)
  const previousList = useRef<{ notes: typeof notes; visibleIds: string[]; positions: Map<string, number> }>(null)
  const normalizedQuery = query.trim().toLocaleLowerCase('ru')
  const visibleNotes = normalizedQuery ? notes.filter((note) => {
    const draft = draftById.get(note.id)
    return `${draft?.title ?? note.title}\n${draft?.body ?? note.body}`.toLocaleLowerCase('ru').includes(normalizedQuery)
  }) : notes
  const current = notes.find((note) => note.id === selectedId)

  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return

    const previous = previousList.current
    const visibleIds = visibleNotes.map(({ id }) => id)
    if (previous && previous.visibleIds.length === visibleIds.length
      && visibleIds.every((id, index) => id === previous.visibleIds[index])) {
      previous.notes = notes
      return
    }

    const oldIds = new Set(previous?.notes.map(({ id }) => id))
    const ids = new Set(notes.map(({ id }) => id))
    const rows = [...list.querySelectorAll<HTMLLIElement>('[data-note-id]')].map((row, index) => ({
      id: visibleNotes[index].id,
      row,
      top: row.offsetTop,
    }))
    const positions = new Map(rows.map(({ id, top }) => [id, top]))
    previousList.current = { notes, visibleIds, positions }
    if (!previous || matchMedia('(prefers-reduced-motion: reduce)').matches) return

    const added = notes.some((note) => !oldIds.has(note.id))
    const removed = [...oldIds].some((id) => !ids.has(id))
    if (!added && !removed) return

    let shifted = false
    const options = { duration: 180, easing: 'cubic-bezier(.2, .75, .3, 1)' }
    for (const { id, row, top } of rows) {
      const before = previous.positions.get(id)
      const distance = before === undefined ? 0 : before - top
      if (distance || !oldIds.has(id)) {
        shifted ||= distance !== 0
        row.getAnimations().forEach((animation) => animation.cancel())
        row.animate([
          { transform: `translateY(${distance || (before === undefined ? -5 : 0)}px)`, opacity: before === undefined ? 0 : 1 },
          { transform: 'translateY(0)', opacity: 1 },
        ], options)
      }
    }

    if (removed && !shifted && rows.length) list.animate([{ opacity: 0.8 }, { opacity: 1 }], options)
  })

  return (
    <section className="notes-workbench" aria-label="Рабочая область заметок">
      <aside className="notes-sidebar" aria-labelledby="notes-heading">
        <header className="sidebar-heading">
          <h1 id="notes-heading">Заметки</h1>
          <button type="button" className="create-note" aria-label="Новая заметка" title="Новая заметка"
            disabled={!connected || isClosing || isCreating} onClick={onCreate}>
            <Plus size={18} aria-hidden="true" />
          </button>
        </header>
        <label className="note-search">
          <Search size={16} aria-hidden="true" />
          <input type="search" aria-label="Поиск заметок" placeholder="Поиск заметок"
            value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
        </label>
        {failure && <div className="list-error">
          <p role="alert" tabIndex={0}>{failure}</p>
          <button type="button" className="quiet-button" disabled={isClosing} onClick={() => void controller.load()}>Обновить список</button>
        </div>}
        {isLoading && <p className={notes.length ? 'visually-hidden' : 'list-status notes-loading'} role="status">
          {notes.length ? 'Обновляем список…' : 'Загружаем заметки…'}
        </p>}
        {isLoading && notes.length === 0 && <div className="note-skeleton" aria-hidden="true">
          {[0, 1, 2].map((row) => <div key={row}><span /><span /><span /></div>)}
        </div>}
        {notes.length > 0 && visibleNotes.length === 0 && <p className="list-status" role="status">Ничего не найдено</p>}
        <div className="note-list-scroll">
          <ul className="note-list" ref={listRef}>
            {visibleNotes.map((note) => {
              const draft = draftById.get(note.id)
              const title = (draft?.title ?? note.title).trim()
              const timestamp = new Date(note.updatedAt)
              return (
                <li key={note.id} data-note-id={note.id}>
                  <button type="button" className="note-row" aria-current={note.id === selectedId ? 'true' : undefined}
                    onClick={() => controller.select(note.id)}>
                    <span className="note-row-title">{title || 'Без заголовка'}</span>
                    <NoteSummary body={draft?.body ?? note.body} failed={errors.has(note.id)} />
                    {Number.isFinite(timestamp.getTime()) && <time dateTime={note.updatedAt}>{updatedLabel(timestamp)}</time>}
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      </aside>
      {current
        ? <NoteEditor key={current.id} note={current} controller={controller} />
        : <section className="editor-empty" aria-label="Редактор">
            {notes.length > 0 && <h2>Выберите заметку</h2>}
            {connected && notes.length === 0 && !isLoading && !failure && <p>Создайте первую заметку</p>}
          </section>}
    </section>
  )
}
