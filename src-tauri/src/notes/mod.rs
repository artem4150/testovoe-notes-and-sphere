mod storage;

use std::{sync::Arc, time::Duration};
pub(crate) use storage::Notes;
use storage::{Note, NotesError, NotesResult};
use tauri::{async_runtime, State};

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> NotesResult<T> + Send + 'static,
) -> NotesResult<T> {
    async_runtime::spawn_blocking(work).await.map_err(|error| {
        NotesError::io("STORE_UNAVAILABLE", "Хранилище заметок недоступно.", error)
    })?
}

pub async fn create_from_menu(notes: Arc<Notes>) -> NotesResult<Note> {
    blocking(move || notes.create()).await
}

#[tauri::command]
pub async fn get_notes(notes: State<'_, Arc<Notes>>) -> NotesResult<Vec<Note>> {
    let notes = Arc::clone(&notes);
    tokio::time::sleep(Duration::from_secs(2)).await;
    blocking(move || notes.list()).await
}

#[tauri::command]
pub async fn create_note(notes: State<'_, Arc<Notes>>) -> NotesResult<Note> {
    create_from_menu(Arc::clone(&notes)).await
}

#[tauri::command]
pub async fn update_note(
    notes: State<'_, Arc<Notes>>,
    note_id: String,
    title: String,
    body: String,
) -> NotesResult<Note> {
    let notes = Arc::clone(&notes);
    blocking(move || notes.update(&note_id, title, body)).await
}

#[tauri::command]
pub async fn delete_note(notes: State<'_, Arc<Notes>>, note_id: String) -> NotesResult<()> {
    let notes = Arc::clone(&notes);
    blocking(move || notes.delete(&note_id)).await
}
