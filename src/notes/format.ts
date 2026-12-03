const date = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' })
const time = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' })

export function updatedLabel(timestamp: Date) {
  const today = new Date()
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  const day = timestamp.toDateString()
  const label = day === today.toDateString() ? 'Сегодня'
    : day === yesterday.toDateString() ? 'Вчера' : date.format(timestamp)
  return `${label}, ${time.format(timestamp)}`
}
