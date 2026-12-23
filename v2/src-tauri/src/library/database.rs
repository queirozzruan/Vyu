use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
    time::{SystemTime, UNIX_EPOCH},
};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::LibraryError;
use crate::reader::Format;

const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS roots (
        id TEXT PRIMARY KEY, path TEXT UNIQUE NOT NULL, name TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS books (
        id TEXT PRIMARY KEY, path TEXT UNIQUE NOT NULL, title TEXT NOT NULL,
        directory TEXT NOT NULL, directory_name TEXT NOT NULL, format TEXT NOT NULL,
        fingerprint TEXT NOT NULL, revision TEXT NOT NULL,
        last_opened INTEGER, favorite INTEGER NOT NULL DEFAULT 0,
        seen INTEGER NOT NULL DEFAULT 0, page INTEGER NOT NULL DEFAULT 0,
        page_count INTEGER NOT NULL DEFAULT 0, anchor REAL NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS root_books (
        root_id TEXT REFERENCES roots(id) ON DELETE CASCADE,
        book_id TEXT REFERENCES books(id) ON DELETE CASCADE,
        PRIMARY KEY(root_id, book_id)
    );
    CREATE INDEX IF NOT EXISTS root_books_book ON root_books(book_id);
    CREATE TABLE IF NOT EXISTS preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    PRAGMA user_version = 1;
";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Root {
    pub id: String,
    path: String,
    name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Book {
    id: String,
    title: String,
    directory: String,
    directory_name: String,
    format: String,
    revision: String,
    in_collection: bool,
    last_opened: Option<i64>,
    favorite: bool,
    seen: bool,
    page: u32,
    page_count: u32,
}

#[derive(Clone, Copy, Serialize)]
pub struct Position {
    pub page: u32,
    pub anchor: f64,
}

#[derive(Serialize)]
pub struct Snapshot {
    roots: Vec<Root>,
    books: Vec<Book>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookUpdate {
    favorite: Option<bool>,
    seen: Option<bool>,
}

pub struct FileRecord {
    path: String,
    title: String,
    directory: String,
    directory_name: String,
    format: Format,
    fingerprint: String,
}

impl FileRecord {
    pub fn read(path: &Path) -> Result<Self, LibraryError> {
        let format = Format::from_path(path).ok_or(LibraryError::Unreadable)?;
        let metadata = fs::metadata(path)?;
        if !metadata.is_file() {
            return Err(LibraryError::Unreadable);
        }
        let directory = path.parent().ok_or(LibraryError::Unreadable)?;
        let modified = metadata.modified()?.duration_since(UNIX_EPOCH).ok();
        Ok(Self {
            path: path_text(path)?,
            title: path
                .file_stem()
                .ok_or(LibraryError::Unreadable)?
                .to_string_lossy()
                .into_owned(),
            directory: path_text(directory)?,
            directory_name: directory
                .file_name()
                .unwrap_or(directory.as_os_str())
                .to_string_lossy()
                .into_owned(),
            format,
            fingerprint: format!("{}:{modified:?}", metadata.len()),
        })
    }
}

pub fn path_text(path: &Path) -> Result<String, LibraryError> {
    path.to_str()
        .map(str::to_owned)
        .ok_or(LibraryError::Unreadable)
}

pub struct Database(Mutex<Connection>);

impl Database {
    pub fn open(path: &Path) -> Result<Self, LibraryError> {
        let connection = Connection::open(path)?;
        connection.execute_batch("PRAGMA foreign_keys = ON;")?;
        // All writes commit synchronously in a local file. A closed app can be backed up by copying it.
        connection.execute_batch(SCHEMA)?;
        Ok(Self(Mutex::new(connection)))
    }

    fn lock(&self) -> Result<MutexGuard<'_, Connection>, LibraryError> {
        self.0.lock().map_err(|_| LibraryError::Storage)
    }

    pub fn replace_root(&self, path: &Path, records: &[FileRecord]) -> Result<(), LibraryError> {
        let name = path
            .file_name()
            .unwrap_or(path.as_os_str())
            .to_string_lossy();
        let path = path_text(path)?;
        let mut connection = self.lock()?;
        let tx = connection.transaction()?;
        tx.execute(
            "INSERT INTO roots(id, path, name) VALUES (?1, ?2, ?3) ON CONFLICT(path) DO NOTHING",
            params![uuid::Uuid::new_v4().to_string(), path, name],
        )?;
        let root: String =
            tx.query_row("SELECT id FROM roots WHERE path = ?1", [&path], |row| {
                row.get(0)
            })?;
        tx.execute("DELETE FROM root_books WHERE root_id = ?1", [&root])?;
        for record in records {
            let id = upsert_book(&tx, record)?;
            tx.execute(
                "INSERT OR IGNORE INTO root_books VALUES (?1, ?2)",
                params![root, id],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn root_path(&self, id: &str) -> Result<PathBuf, LibraryError> {
        self.lock()?
            .query_row("SELECT path FROM roots WHERE id = ?1", [id], |row| {
                row.get::<_, String>(0).map(PathBuf::from)
            })
            .optional()?
            .ok_or(LibraryError::NotFound)
    }

    pub fn remove_root(&self, id: &str) -> Result<(), LibraryError> {
        self.lock()?
            .execute("DELETE FROM roots WHERE id = ?1", [id])?;
        Ok(())
    }

    pub fn snapshot(&self) -> Result<Snapshot, LibraryError> {
        let connection = self.lock()?;
        let mut roots =
            connection.prepare("SELECT id, path, name FROM roots ORDER BY name COLLATE NOCASE")?;
        let roots = roots
            .query_map([], |row| {
                Ok(Root {
                    id: row.get(0)?,
                    path: row.get(1)?,
                    name: row.get(2)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut books = connection.prepare(
            "SELECT id, title, directory, directory_name, format, revision,
                EXISTS(SELECT 1 FROM root_books WHERE book_id = books.id), last_opened, favorite, seen, page, page_count
             FROM books WHERE last_opened IS NOT NULL OR favorite OR seen
                OR EXISTS(SELECT 1 FROM root_books WHERE book_id = books.id)
             ORDER BY title COLLATE NOCASE, path"
        )?;
        let books = books
            .query_map([], |row| {
                Ok(Book {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    directory: row.get(2)?,
                    directory_name: row.get(3)?,
                    format: row.get(4)?,
                    revision: row.get(5)?,
                    in_collection: row.get(6)?,
                    last_opened: row.get(7)?,
                    favorite: row.get(8)?,
                    seen: row.get(9)?,
                    page: row.get(10)?,
                    page_count: row.get(11)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(Snapshot { roots, books })
    }

    pub fn book_path(&self, id: &str) -> Result<PathBuf, LibraryError> {
        self.lock()?
            .query_row("SELECT path FROM books WHERE id = ?1", [id], |row| {
                row.get::<_, String>(0).map(PathBuf::from)
            })
            .optional()?
            .ok_or(LibraryError::NotFound)
    }

    pub fn cover_source(&self, id: &str, revision: &str) -> Result<PathBuf, LibraryError> {
        self.lock()?
            .query_row(
                "SELECT path FROM books WHERE id = ?1 AND revision = ?2",
                [id, revision],
                |row| row.get::<_, String>(0).map(PathBuf::from),
            )
            .optional()?
            .ok_or(LibraryError::NotFound)
    }

    pub fn open_book(&self, path: &Path) -> Result<(String, Position), LibraryError> {
        let record = FileRecord::read(path)?;
        let mut connection = self.lock()?;
        let tx = connection.transaction()?;
        let id = upsert_book(&tx, &record)?;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as i64;
        tx.execute(
            "UPDATE books SET last_opened = ?1 WHERE id = ?2",
            params![now, id],
        )?;
        let position = tx.query_row(
            "SELECT page, anchor FROM books WHERE id = ?1",
            [&id],
            |row| {
                Ok(Position {
                    page: row.get(0)?,
                    anchor: row.get(1)?,
                })
            },
        )?;
        tx.commit()?;
        Ok((id, position))
    }

    pub fn save_position(
        &self,
        id: &str,
        page: u32,
        count: u32,
        anchor: f64,
    ) -> Result<(), LibraryError> {
        self.lock()?.execute(
            "UPDATE books SET page = ?1, page_count = ?2, anchor = ?3 WHERE id = ?4",
            params![page, count, anchor, id],
        )?;
        Ok(())
    }

    pub fn update_book(&self, id: &str, update: BookUpdate) -> Result<(), LibraryError> {
        self.lock()?.execute("UPDATE books SET favorite = COALESCE(?1, favorite), seen = COALESCE(?2, seen) WHERE id = ?3",
            params![update.favorite, update.seen, id])?;
        Ok(())
    }

    pub fn preferences(&self) -> Result<std::collections::BTreeMap<String, String>, LibraryError> {
        let connection = self.lock()?;
        let mut query = connection.prepare("SELECT key, value FROM preferences")?;
        let pairs = query.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(pairs.collect::<rusqlite::Result<_>>()?)
    }

    pub fn preference(&self, key: &str, value: &str) -> Result<(), LibraryError> {
        self.lock()?.execute(
            "INSERT INTO preferences(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }
}

fn upsert_book(connection: &Connection, record: &FileRecord) -> rusqlite::Result<String> {
    connection.query_row(
        "INSERT INTO books(id,path,title,directory,directory_name,format,fingerprint,revision)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8)
         ON CONFLICT(path) DO UPDATE SET title = excluded.title, directory = excluded.directory,
            directory_name = excluded.directory_name, format = excluded.format,
            revision = CASE WHEN fingerprint = excluded.fingerprint THEN revision ELSE excluded.revision END,
            fingerprint = excluded.fingerprint
         RETURNING id",
        params![uuid::Uuid::new_v4().to_string(), record.path, record.title, record.directory,
            record.directory_name, record.format.as_str(), record.fingerprint, uuid::Uuid::new_v4().to_string()],
        |row| row.get(0),
    )
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn overlapping_roots_keep_a_single_book_and_preserve_its_progress() {
        let directory = tempfile::tempdir().unwrap();
        let collection = directory.path().join("Coleção");
        let series = collection.join("Série");
        fs::create_dir_all(&series).unwrap();
        let path = series.join("Capítulo.cbr");
        fs::write(&path, b"first revision").unwrap();
        let database_path = directory.path().join("vyu.db");

        let database = Database::open(&database_path).unwrap();
        let record = FileRecord::read(&path).unwrap();
        database
            .replace_root(&collection, std::slice::from_ref(&record))
            .unwrap();
        database.replace_root(&series, &[record]).unwrap();
        let initial = database.snapshot().unwrap();
        assert_eq!(initial.books.len(), 1);
        let revision = initial.books[0].revision.clone();
        let (id, _) = database.open_book(&path).unwrap();
        database.save_position(&id, 4, 30, 0.4).unwrap();
        database
            .update_book(
                &id,
                BookUpdate {
                    favorite: Some(true),
                    seen: None,
                },
            )
            .unwrap();
        database.remove_root(&initial.roots[0].id).unwrap();
        assert!(database.snapshot().unwrap().books[0].in_collection);
        drop(database);

        fs::write(&path, b"replaced original file").unwrap();
        let database = Database::open(&database_path).unwrap();
        let root = database.snapshot().unwrap().roots.remove(0);
        database
            .replace_root(Path::new(&root.path), &[FileRecord::read(&path).unwrap()])
            .unwrap();
        let snapshot = database.snapshot().unwrap();
        assert_eq!(snapshot.books.len(), 1);
        assert_ne!(snapshot.books[0].revision, revision);
        assert_eq!(snapshot.books[0].id, id);
        assert_eq!(snapshot.books[0].page, 4);
        assert!(snapshot.books[0].favorite);
        database.remove_root(&root.id).unwrap();
        assert!(!database.snapshot().unwrap().books[0].in_collection);
    }
}
