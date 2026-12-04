use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{self, BufWriter, Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tempfile::NamedTempFile;
use time::{format_description::well_known::Rfc3339, OffsetDateTime};
use uuid::Uuid;

const MAX_FILE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_NOTE_BYTES: usize = 4 * 1024 * 1024;
const MAX_ID_BYTES: usize = 1024;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    id: String,
    title: String,
    body: String,
    updated_at: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct NotesError {
    pub code: &'static str,
    pub message: &'static str,
}

impl NotesError {
    fn new(code: &'static str, message: &'static str) -> Self {
        Self { code, message }
    }

    pub(super) fn io(
        code: &'static str,
        message: &'static str,
        error: impl std::fmt::Display,
    ) -> Self {
        eprintln!("{code}: {error}");
        Self::new(code, message)
    }
}

pub(super) type NotesResult<T> = Result<T, NotesError>;

pub struct Notes {
    directory: PathBuf,
    gate: Mutex<()>,
}

impl Notes {
    pub fn new(directory: PathBuf) -> Self {
        Self {
            directory,
            gate: Mutex::new(()),
        }
    }

    fn read(path: &Path) -> NotesResult<Vec<Note>> {
        let file = match File::open(path) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(read_failed(error)),
        };
        if file.metadata().map_err(read_failed)?.len() > MAX_FILE_BYTES {
            return Err(file_too_large());
        }
        let mut bytes = Vec::new();
        file.take(MAX_FILE_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(read_failed)?;
        if bytes.len() as u64 > MAX_FILE_BYTES {
            return Err(file_too_large());
        }
        read_notes(bytes.as_slice())
    }

    fn write(&self, target: &Path, notes: &[Note]) -> NotesResult<()> {
        let result = (|| -> io::Result<bool> {
            fs::create_dir_all(&self.directory)?;
            let mut staging = NamedTempFile::new_in(&self.directory)?;
            {
                let mut writer = BufWriter::new(staging.as_file_mut());
                serde_json::to_writer(&mut writer, notes)?;
                writer.flush()?;
            }
            if staging.as_file().metadata()?.len() > MAX_FILE_BYTES {
                return Ok(false);
            }
            staging.as_file().sync_all()?;
            let staging = staging.into_temp_path();
            fs::rename(&staging, target)?;
            Ok(true)
        })();
        let written = result.map_err(|error| {
            NotesError::io(
                "WRITE_FAILED",
                "Не удалось записать заметки. Проверьте доступ к файлу и повторите.",
                error,
            )
        })?;
        if written {
            Ok(())
        } else {
            Err(file_too_large())
        }
    }

    pub(super) fn list(&self) -> NotesResult<Vec<Note>> {
        let _guard = self.lock()?;
        Self::read(&self.directory.join("notes.json"))
    }

    fn lock(&self) -> NotesResult<std::sync::MutexGuard<'_, ()>> {
        self.gate.lock().map_err(|error| {
            NotesError::io("STORE_UNAVAILABLE", "Хранилище заметок недоступно.", error)
        })
    }

    fn mutate<T>(&self, change: impl FnOnce(&mut Vec<Note>) -> NotesResult<T>) -> NotesResult<T> {
        let _guard = self.lock()?;
        let target = self.directory.join("notes.json");
        let mut notes = Self::read(&target)?;
        let result = change(&mut notes)?;
        self.write(&target, &notes)?;
        Ok(result)
    }

    pub(super) fn create(&self) -> NotesResult<Note> {
        self.mutate(|notes| {
            let note = Note {
                id: Uuid::new_v4().to_string(),
                title: String::new(),
                body: String::new(),
                updated_at: timestamp()?,
            };
            notes.insert(0, note.clone());
            Ok(note)
        })
    }

    pub(super) fn update(&self, id: &str, title: String, body: String) -> NotesResult<Note> {
        validate_id_size(id)?;
        if title.len().saturating_add(body.len()) > MAX_NOTE_BYTES {
            return Err(NotesError::new(
                "NOTE_TOO_LARGE",
                "Заголовок и текст заметки вместе превышают 4 МиБ.",
            ));
        }
        self.mutate(|notes| {
            let note = notes
                .iter_mut()
                .find(|note| note.id == id)
                .ok_or_else(missing_note)?;
            note.updated_at = timestamp()?;
            note.title = title;
            note.body = body;
            Ok(note.clone())
        })
    }

    pub(super) fn delete(&self, id: &str) -> NotesResult<()> {
        validate_id_size(id)?;
        self.mutate(|notes| {
            let index = notes
                .iter()
                .position(|note| note.id == id)
                .ok_or_else(missing_note)?;
            notes.remove(index);
            Ok(())
        })
    }
}

fn file_too_large() -> NotesError {
    NotesError::new(
        "FILE_TOO_LARGE",
        "Файл заметок превышает 32 МиБ. Сохранённый файл оставлен без изменений.",
    )
}

fn validate_id_size(id: &str) -> NotesResult<()> {
    if id.len() > MAX_ID_BYTES {
        return Err(NotesError::new(
            "INVALID_NOTE_ID",
            "Идентификатор заметки превышает 1 КиБ.",
        ));
    }
    Ok(())
}

fn read_notes(reader: impl io::Read) -> NotesResult<Vec<Note>> {
    let notes: Vec<Note> = serde_json::from_reader(reader).map_err(|error| {
        if error.is_io() {
            read_failed(error)
        } else {
            NotesError::io(
                "INVALID_JSON",
                "Файл заметок повреждён. Его содержимое сохранено.",
                error,
            )
        }
    })?;
    validate_notes(&notes)?;
    Ok(notes)
}

fn validate_notes(notes: &[Note]) -> NotesResult<()> {
    let mut ids = HashSet::with_capacity(notes.len());
    for note in notes {
        if !ids.insert(note.id.as_str()) {
            return Err(NotesError::new(
                "INVALID_NOTE_DATA",
                "В файле заметок есть повторяющиеся идентификаторы. Файл оставлен без изменений.",
            ));
        }
        if !OffsetDateTime::parse(&note.updated_at, &Rfc3339)
            .is_ok_and(|timestamp| timestamp.offset().is_utc())
        {
            return Err(NotesError::new(
                "INVALID_NOTE_DATA",
                "В файле заметок есть некорректное время изменения. Ожидается дата в UTC. Файл оставлен без изменений.",
            ));
        }
    }
    Ok(())
}

fn read_failed(error: impl std::fmt::Display) -> NotesError {
    NotesError::io("READ_FAILED", "Не удалось прочитать файл заметок.", error)
}

fn timestamp() -> NotesResult<String> {
    OffsetDateTime::now_utc().format(&Rfc3339).map_err(|error| {
        NotesError::io(
            "INVALID_TIMESTAMP",
            "Не удалось получить время изменения.",
            error,
        )
    })
}

fn missing_note() -> NotesError {
    NotesError::new("NOTE_NOT_FOUND", "Эта заметка уже удалена.")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Read, thread};

    #[test]
    fn crud_persists_to_disk() -> Result<(), Box<dyn std::error::Error>> {
        let directory = tempfile::tempdir()?;
        let notes = Notes::new(directory.path().to_path_buf());
        assert!(notes.list().expect("initial list").is_empty());
        let note = notes.create().expect("create");
        assert_eq!(note.title, "");
        assert_eq!(note.body, "");
        let saved = notes
            .update(&note.id, "Заголовок".into(), "Текст".into())
            .expect("update");
        let reopened = Notes::new(directory.path().to_path_buf());
        let listed = reopened.list().expect("reopen");
        assert_eq!(listed[0].id, note.id);
        assert_eq!(listed[0].title, "Заголовок");
        assert_eq!(listed[0].body, "Текст");
        assert_eq!(listed[0].updated_at, saved.updated_at);
        reopened.delete(&note.id).expect("delete");
        assert!(notes.list().expect("list after delete").is_empty());
        assert_eq!(
            notes.delete(&note.id).expect_err("missing note").code,
            "NOTE_NOT_FOUND"
        );
        Ok(())
    }

    #[test]
    fn protects_invalid_json() -> io::Result<()> {
        let directory = tempfile::tempdir()?;
        let target = directory.path().join("notes.json");
        fs::write(&target, b"{broken")?;
        let notes = Notes::new(directory.path().to_path_buf());
        assert_eq!(notes.list().expect_err("invalid JSON").code, "INVALID_JSON");
        assert_eq!(
            notes.create().expect_err("refuse overwrite").code,
            "INVALID_JSON"
        );
        assert_eq!(fs::read(target)?, b"{broken");
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn failed_update_preserves_saved_json_and_can_be_retried() -> io::Result<()> {
        let directory = tempfile::tempdir()?;
        let target = directory.path().join("notes.json");
        let notes = Notes::new(directory.path().to_path_buf());
        let note = notes.create().expect("create note");
        let original = fs::read(&target)?;

        let permissions = fs::metadata(&target)?.permissions();
        let mut read_only = permissions.clone();
        read_only.set_readonly(true);
        fs::set_permissions(&target, read_only)?;
        let result = notes.update(&note.id, "Новый заголовок".into(), "Новый текст".into());
        fs::set_permissions(&target, permissions)?;

        let error = result.expect_err("Windows should refuse to replace a read-only file");
        assert_eq!(error.code, "WRITE_FAILED");
        assert_eq!(fs::read(&target)?, original);
        assert_eq!(fs::read_dir(directory.path())?.count(), 1);

        notes
            .update(&note.id, "Новый заголовок".into(), "Новый текст".into())
            .expect("retry update after restoring permissions");
        let reopened = Notes::new(directory.path().to_path_buf());
        let saved = reopened.list().expect("reopen updated file");
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].id, note.id);
        assert_eq!(saved[0].title, "Новый заголовок");
        assert_eq!(saved[0].body, "Новый текст");
        Ok(())
    }

    #[test]
    fn preserves_json_with_duplicate_ids_or_invalid_timestamps() -> io::Result<()> {
        let directory = tempfile::tempdir()?;
        let target = directory.path().join("notes.json");
        let storage = Notes::new(directory.path().to_path_buf());
        let valid = storage.create().expect("create a valid note");
        let fixtures = [
            vec![valid.clone(), valid.clone()],
            vec![Note {
                updated_at: "invalid date".into(),
                ..valid.clone()
            }],
            vec![Note {
                updated_at: "2026-12-04T10:00:00+05:00".into(),
                ..valid.clone()
            }],
        ];

        for fixture in fixtures {
            let original = serde_json::to_vec(&fixture)?;
            fs::write(&target, &original)?;
            let errors = [
                storage.list().expect_err("reject invalid data"),
                storage.create().expect_err("refuse create"),
                storage
                    .update(&valid.id, "Title".into(), "Body".into())
                    .expect_err("refuse update"),
                storage.delete(&valid.id).expect_err("refuse delete"),
            ];
            for error in errors {
                assert_eq!(error.code, "INVALID_NOTE_DATA");
            }
            assert_eq!(fs::read(&target)?, original);
        }

        let utc = Note {
            updated_at: "2026-12-04T05:00:00+00:00".into(),
            ..valid
        };
        fs::write(&target, serde_json::to_vec(&[utc])?)?;
        assert_eq!(storage.list().expect("accept explicit UTC offset").len(), 1);
        Ok(())
    }

    #[test]
    fn distinguishes_io_failure_during_json_read() {
        struct InterruptedReader;
        impl Read for InterruptedReader {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                Err(io::Error::other("simulated read failure"))
            }
        }

        let reader = (&b"["[..]).chain(InterruptedReader);
        let error = read_notes(reader).expect_err("read fails after first byte");
        assert_eq!(error.code, "READ_FAILED");
    }

    #[test]
    fn concurrent_creates_do_not_lose_notes() -> io::Result<()> {
        let directory = tempfile::tempdir()?;
        let notes = Notes::new(directory.path().to_path_buf());
        thread::scope(|scope| {
            for _ in 0..12 {
                scope.spawn(|| notes.create().expect("concurrent create"));
            }
        });
        let listed = notes.list().expect("list after concurrent writes");
        assert_eq!(listed.len(), 12);
        assert_eq!(
            listed
                .iter()
                .map(|note| &note.id)
                .collect::<HashSet<_>>()
                .len(),
            12
        );
        Ok(())
    }

    #[test]
    fn oversized_input_preserves_saved_notes() -> Result<(), Box<dyn std::error::Error>> {
        let directory = tempfile::tempdir()?;
        let notes = Notes::new(directory.path().to_path_buf());
        let note = notes.create().map_err(|error| error.message)?;
        let target = directory.path().join("notes.json");
        let original = fs::read(&target)?;
        let error = notes
            .update(&note.id, String::new(), "a".repeat(MAX_NOTE_BYTES + 1))
            .expect_err("note must fit the IPC limit");
        assert_eq!(error.code, "NOTE_TOO_LARGE");
        assert_eq!(fs::read(&target)?, original);

        File::options()
            .write(true)
            .open(&target)?
            .set_len(MAX_FILE_BYTES + 1)?;
        let oversized = fs::read(&target)?;
        let error = notes
            .create()
            .expect_err("oversized file cannot be mutated");
        assert_eq!(error.code, "FILE_TOO_LARGE");
        assert_eq!(fs::read(&target)?, oversized);
        Ok(())
    }
}
