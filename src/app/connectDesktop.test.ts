/// <reference lib="es2024.promise" />

import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { emit } from '@tauri-apps/api/event'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { JSDOM } from 'jsdom'
import { Provider } from 'jotai'
import { act, createElement } from 'react'
import type { Note, NotesError } from '../desktop'

const existing: Note = {
  id: 'existing', title: 'Открытая заметка', body: 'Сохранённый текст', updatedAt: '2026-12-04T00:00:00Z',
}

function element<T extends Element = HTMLElement>(selector: string) {
  const found = document.querySelector<T>(selector)
  assert.ok(found, `Missing element: ${selector}`)
  return found
}

async function startDesktop(context: TestContext, ipc: Parameters<typeof mockIPC>[0]) {
  const { window } = new JSDOM('<div id="root"></div>', { url: 'http://localhost' })
  const browserGlobals = {
    window, document: window.document, localStorage: window.localStorage, navigator: window.navigator,
    matchMedia: () => ({ matches: true }), IS_REACT_ACT_ENVIRONMENT: true,
  }
  const previousGlobals = new Map<string, PropertyDescriptor | undefined>()
  for (const [name, value] of Object.entries(browserGlobals)) {
    previousGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { configurable: true, value })
  }

  const { createRoot } = await import('react-dom/client')
  const root = createRoot(element('#root'))
  context.after(async () => {
    try {
      await act(() => Promise.resolve().then(() => { root.unmount() }))
      window.dispatchEvent(new window.Event('pagehide'))
      clearMocks()
    } finally {
      window.close()
      for (const [name, previous] of previousGlobals) {
        if (previous) Object.defineProperty(globalThis, name, previous)
        else Reflect.deleteProperty(globalThis, name)
      }
    }
  })
  mockIPC(ipc, { shouldMockEvents: true })
  const { App } = await import('./App')
  const { connectDesktop } = await import('./connectDesktop')
  const { notes, store } = await import('./state')
  const { confirmedNotes, drafts, ready, saveErrors, saving } = await import('../notes/model')
  store.set(confirmedNotes, [])
  store.set(drafts, new Map())
  store.set(saveErrors, new Map())
  store.set(saving, new Set())
  store.set(ready, false)
  notes.select(null)

  await act(async () => {
    root.render(createElement(Provider, { store }, createElement(App)))
    await connectDesktop()
  })
}

await test('note-created from the native menu opens the note and refreshes the visible list', async (context) => {
  const created = { ...existing, id: 'from-menu', title: 'Создана через меню', body: '' }
  const other = { ...existing, id: 'other', title: 'Заметка из обновлённого списка' }
  const refresh = Promise.withResolvers<Note[]>()
  let listRequests = 0
  await startDesktop(context, (command) => {
    if (command === 'frontend_ready') return
    if (command === 'get_notes') return ++listRequests === 1 ? [existing] : refresh.promise
    assert.fail(`Unexpected command: ${command}`)
  })
  assert.equal(element('.note-row[aria-current] .note-row-title').textContent, existing.title)

  await act(async () => { await emit('note-created', created) })
  assert.equal(listRequests, 2)
  assert.equal(element('.note-row[aria-current] .note-row-title').textContent, created.title)
  const title = element<HTMLInputElement>('.note-title')
  assert.equal(title.value, created.title)
  assert.equal(document.activeElement, title)

  await act(() => Promise.resolve().then(() => { refresh.resolve([created, other, existing]) }))
  assert.deepEqual([...document.querySelectorAll('.note-row-title')].map((row) => row.textContent),
    [created.title, other.title, existing.title])
  assert.equal(element('.note-row[aria-current] .note-row-title').textContent, created.title)
})

await test('closing can confirm the same attempt after an IPC failure', async (context) => {
  const confirmations: unknown[] = []
  const updates: unknown[] = []
  await startDesktop(context, (command, args) => {
    if (command === 'frontend_ready') return
    if (command === 'get_notes') return [existing]
    if (command === 'update_note') {
      updates.push(args)
      return { ...existing, body: 'Последняя правка' }
    }
    if (command === 'complete_close') {
      confirmations.push(args)
      if (confirmations.length === 1) return Promise.reject(new Error('IPC temporarily unavailable'))
      return
    }
    assert.fail(`Unexpected command: ${command}`)
  })

  const { notes, store } = await import('./state')
  const { closing } = await import('../notes/model')
  const { sphereSettings } = await import('../sphere/settings')
  act(() => {
    notes.edit(existing.id, 'body', 'Последняя правка')
    store.set(sphereSettings, { size: 1.5 })
  })
  await act(async () => { await emit('app-close-requested', { attemptId: 7 }) })
  assert.equal(store.get(closing), true)
  assert.equal(updates.length, 1)
  const persisted: unknown = JSON.parse(localStorage.getItem('medtestovoe.sphere-settings.v1') ?? '{}')
  assert.deepEqual(persisted, store.get(sphereSettings))
  await act(async () => { await emit('app-close-requested', { attemptId: 7 }) })
  assert.deepEqual(confirmations, [{ attemptId: 7, saved: true }, { attemptId: 7, saved: true }])
  assert.equal(updates.length, 1)
  await act(async () => { await emit('app-close-cancelled', { attemptId: 7 }) })
  assert.equal(store.get(closing), false)
})

await test('a structured Rust write error is visible and retry saves the draft', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const error: NotesError = { code: 'WRITE_FAILED', message: 'Не удалось записать заметки. Повторите запись.' }
  const body = 'Черновик, который должен сохраниться'
  const failedResponse = Promise.withResolvers<Note>()
  let writes = 0
  await startDesktop(context, (command, args) => {
    if (command === 'frontend_ready') return
    if (command === 'get_notes') return [existing]
    if (command === 'update_note') {
      assert.deepEqual(args, { noteId: existing.id, title: existing.title, body })
      if (++writes === 1) return failedResponse.promise
      return { ...existing, body }
    }
    assert.fail(`Unexpected command: ${command}`)
  })

  const editor = element<HTMLTextAreaElement>('.note-body')
  await act(() => Promise.resolve().then(() => {
    // Let React observe the change through the input event, as it would for user input.
    assert.ok(Reflect.set(window.HTMLTextAreaElement.prototype, 'value', body, editor))
    editor.dispatchEvent(new window.Event('input', { bubbles: true }))
  }))
  await act(() => Promise.resolve().then(() => { context.mock.timers.tick(450) }))
  assert.equal(writes, 1)
  assert.equal(element('.save-state').textContent, 'Сохранение…')
  await act(() => Promise.resolve().then(() => { failedResponse.reject(error) }))
  assert.equal(element('.save-error [role="alert"]').textContent, error.message)
  assert.equal(editor.value, body)

  await act(() => Promise.resolve().then(() => { element('.save-error button').click() }))
  assert.equal(writes, 2)
  assert.equal(editor.value, body)
  assert.equal(document.querySelector('.save-error'), null)
  assert.equal(element('.save-state').textContent, 'Сохранено')
})
