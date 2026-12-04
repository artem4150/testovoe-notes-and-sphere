import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createStore } from 'jotai'
import type { Note } from '../desktop'
import {
  closing, confirmedNotes, createNotesController, drafts, loadError, loading, ready, saveErrors,
  selected, type NotesApi,
} from './model'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((success, failure) => {
    resolve = success
    reject = failure
  })
  return { promise, resolve, reject }
}

function note(id: string, body = ''): Note {
  return { id, title: id, body, updatedAt: '2026-12-03T00:00:00Z' }
}

function fixture(override: Partial<NotesApi>) {
  const store = createStore()
  store.set(ready, true)
  store.set(confirmedNotes, [note('A'), note('B')])
  const controller = createNotesController(store, {
    getNotes: () => Promise.resolve([note('A'), note('B')]),
    createNote: () => Promise.resolve(note('C')),
    updateNote: (id, title, body) => Promise.resolve({ ...note(id, body), title }),
    deleteNote: () => Promise.resolve(),
    ...override,
  })
  controller.select('A')
  return { store, controller }
}

await test('debounce, a newer revision during a write, and closing with another note selected', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const first = deferred<Note>()
  const writes: [string, string][] = []
  const { store, controller } = fixture({
    updateNote: async (id, title, body) => {
      writes.push([id, body])
      return writes.length === 1 ? first.promise : { ...note(id, body), title }
    },
  })
  controller.edit('A', 'body', 'не отправляется')
  context.mock.timers.tick(300)
  controller.edit('A', 'body', 'первая запись')
  context.mock.timers.tick(449)
  assert.deepEqual(writes, [])
  context.mock.timers.tick(1)
  assert.deepEqual(writes, [['A', 'первая запись']])
  controller.edit('A', 'body', 'последняя A')
  controller.select('B')
  controller.edit('B', 'body', 'последняя B')
  const close = controller.flushForClose()
  assert.equal(store.get(closing), true)
  assert.deepEqual(writes, [['A', 'первая запись']])
  first.resolve(note('A', 'первая запись'))
  await close
  assert.deepEqual(writes, [['A', 'первая запись'], ['A', 'последняя A'], ['B', 'последняя B']])
  assert.equal(store.get(selected), 'B')
  assert.equal(store.get(drafts).size, 0)
})

await test('a burst of creations coalesces refreshes and preserves selection and draft', async () => {
  const previous = deferred<Note[]>()
  const latest = deferred<Note[]>()
  const refreshStarted = deferred<void>()
  let requests = 0
  const { store, controller } = fixture({
    getNotes: () => {
      if (++requests === 1) return previous.promise
      refreshStarted.resolve()
      return latest.promise
    },
  })
  const firstLoad = controller.load()
  controller.created(note('C'))
  controller.created(note('D'))
  controller.edit('D', 'body', 'локальный текст')
  assert.equal(requests, 1)
  assert.equal(store.get(selected), 'D')
  assert.deepEqual(store.get(confirmedNotes).map(({ id }) => id), ['D', 'C', 'A', 'B'])

  previous.reject(new Error('Устаревший ответ'))
  await refreshStarted.promise
  assert.equal(requests, 2)
  assert.equal(store.get(loadError), null)
  assert.equal(store.get(loading), true)

  latest.resolve([note('D'), note('C'), note('A', 'с сервера'), note('B')])
  await firstLoad
  assert.equal(store.get(confirmedNotes).find(({ id }) => id === 'A')?.body, 'с сервера')
  assert.equal(store.get(selected), 'D')
  assert.equal(store.get(drafts).get('D')?.body, 'локальный текст')
  assert.equal(store.get(loadError), null)
  assert.equal(store.get(loading), false)
  await controller.flushForClose()
})

await test('a successful autosave does not notify save-error subscribers', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const response = deferred<Note>()
  const { store, controller } = fixture({ updateNote: () => response.promise })
  const initialErrors = store.get(saveErrors)
  const onErrorsChanged = context.mock.fn()
  const unsubscribe = store.sub(saveErrors, onErrorsChanged)

  controller.edit('A', 'body', 'сохранить в фоне')
  context.mock.timers.tick(450)
  response.resolve(note('A', 'сохранить в фоне'))
  await response.promise

  assert.equal(store.get(confirmedNotes)[0]?.body, 'сохранить в фоне')
  assert.equal(store.get(drafts).size, 0)
  assert.equal(store.get(saveErrors), initialErrors)
  assert.equal(onErrorsChanged.mock.callCount(), 0)
  unsubscribe()
})

await test('a list snapshot from before deletion triggers a refresh without restoring the note', async () => {
  const old = deferred<Note[]>()
  const fresh = deferred<Note[]>()
  let requests = 0
  const refreshStarted = deferred<void>()
  const { store, controller } = fixture({
    getNotes: () => {
      if (++requests === 1) return old.promise
      refreshStarted.resolve()
      return fresh.promise
    },
  })
  const load = controller.load()
  await controller.remove('B')
  old.resolve([note('A'), note('B')])
  await refreshStarted.promise
  assert.equal(requests, 2)
  assert.deepEqual(store.get(confirmedNotes).map(({ id }) => id), ['A'])
  assert.equal(store.get(loading), true)
  fresh.resolve([note('A')])
  await load
})

await test('a final write failure preserves the latest draft for retry', async () => {
  const rejected = deferred<Note>()
  let attempts = 0
  const { store, controller } = fixture({
    updateNote: async (id, title, body) => (++attempts === 1 ? rejected.promise : { ...note(id, body), title }),
  })
  controller.edit('A', 'body', 'важный текст')
  const close = controller.flushForClose()
  const failed = assert.rejects(close, /Отказ записи/)
  rejected.reject(new Error('Отказ записи'))
  await failed
  assert.equal(store.get(drafts).get('A')?.body, 'важный текст')
  assert.equal(store.get(saveErrors).get('A'), 'Отказ записи')
  controller.resume()
  assert.equal(store.get(closing), false)
  await controller.flushForClose()
  assert.equal(store.get(confirmedNotes)[0]?.body, 'важный текст')
  assert.equal(store.get(drafts).size, 0)
})

await test('closing waits for an in-progress deletion and never writes a deleted draft', async () => {
  const first = deferred<Note>()
  const deletingNote = deferred<void>()
  const calls: string[] = []
  const { store, controller } = fixture({
    updateNote: (_id, _title, body) => { calls.push(body); return first.promise },
    deleteNote: (id) => { calls.push('delete ' + id); return deletingNote.promise },
  })
  controller.edit('A', 'body', 'первая запись')
  controller.retry('A')
  controller.edit('A', 'body', 'перед удалением')
  const remove = controller.remove('A')
  const close = controller.flushForClose()
  first.resolve(note('A', 'первая запись'))
  deletingNote.resolve()
  await Promise.all([remove, close])
  assert.deepEqual(calls, ['первая запись', 'delete A'])
  assert.equal(store.get(selected), 'B')
  assert.equal(store.get(drafts).size, 0)
})

await test('closing saves remaining drafts after a failed write is superseded by deletion', async () => {
  const first = deferred<Note>()
  const writes: [string, string][] = []
  const { store, controller } = fixture({
    updateNote: (id, _title, body) => {
      writes.push([id, body])
      return id === 'A' ? first.promise : Promise.resolve(note(id, body))
    },
  })

  controller.edit('A', 'body', 'больше не нужна')
  controller.retry('A')
  controller.edit('B', 'body', 'сохранить при выходе')
  const removed = controller.remove('A')
  const closed = Promise.all([removed, controller.flushForClose()])
  first.reject(new Error('Ошибка записи удаляемой заметки'))
  await closed

  assert.deepEqual(writes, [['A', 'больше не нужна'], ['B', 'сохранить при выходе']])
  assert.deepEqual(store.get(confirmedNotes), [note('B', 'сохранить при выходе')])
  assert.equal(store.get(drafts).size, 0)
  assert.equal(store.get(saveErrors).size, 0)
})

await test('closing keeps the draft when the active write and deletion both fail', async () => {
  const first = deferred<Note>()
  const { store, controller } = fixture({
    updateNote: () => first.promise,
    deleteNote: () => Promise.reject(new Error('Ошибка удаления')),
  })

  controller.edit('A', 'body', 'важный черновик')
  controller.retry('A')
  const removed = controller.remove('A')
  const closed = assert.rejects(controller.flushForClose(), /Ошибка удаления/)
  first.reject(new Error('Ошибка записи'))
  await Promise.all([removed, closed])

  assert.deepEqual(store.get(confirmedNotes).map(({ id }) => id), ['A', 'B'])
  assert.equal(store.get(drafts).get('A')?.body, 'важный черновик')
  assert.equal(store.get(saveErrors).get('A'), 'Ошибка записи')
})
