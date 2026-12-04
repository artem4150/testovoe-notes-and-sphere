import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Provider } from 'jotai'
import { App } from './app/App'
import { connectDesktop } from './app/connectDesktop'
import { notes, store } from './app/state'
import { desktop } from './desktop'
import './style.css'
import './sphere/sphere.css'

const root = document.getElementById('root')
if (!root) throw new Error('Не найдена точка монтирования приложения.')

createRoot(root).render(<StrictMode><Provider store={store}><App /></Provider></StrictMode>)

if (desktop.available()) void connectDesktop().catch(notes.report)
else notes.report('Для работы с заметками откройте приложение через Tauri.')
