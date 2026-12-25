mod database;

use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use rusqlite::Error as SqlError;
use serde::Serialize;
use tauri::{async_runtime, AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

use crate::reader::{ComicDocument, Format, PageImage};
use database::FileRecord;
pub use database::{BookUpdate, Database, Position, Snapshot};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LibraryError {
    Unreadable,
    NotFound,
    Storage,
    InvalidPreference,
}

impl From<std::io::Error> for LibraryError {
    fn from(error: std::io::Error) -> Self {
        if error.kind() == std::io::ErrorKind::NotFound {
            Self::NotFound
        } else {
            Self::Unreadable
        }
    }
}

impl From<SqlError> for LibraryError {
    fn from(error: SqlError) -> Self {
        eprintln!("Vyu SQLite: {error}");
        Self::Storage
    }
}

pub struct Library {
    pub db: Database,
    scan: Mutex<()>,
    covers: Mutex<()>,
    cache: PathBuf,
}

impl Library {
    pub fn open(data: PathBuf, cache: PathBuf) -> Result<Self, LibraryError> {
        fs::create_dir_all(&data)?;
        let cache = cache.join("covers-v1");
        fs::create_dir_all(&cache)?;
        Ok(Self {
            db: Database::open(&data.join("vyu.db"))?,
            scan: Mutex::new(()),
            covers: Mutex::new(()),
            cache,
        })
    }

    fn scan_path(&self, path: &Path) -> Result<(), LibraryError> {
        let mut records = Vec::new();
        for entry in walkdir::WalkDir::new(path).follow_links(false) {
            let entry = entry.map_err(|_| LibraryError::Unreadable)?;
            if entry.file_type().is_file()
                && Format::from_path(entry.path()).is_some()
                && entry.path().to_str().is_some()
            {
                records.push(FileRecord::read(entry.path())?);
            }
        }
        self.db.replace_root(path, &records)
    }

    fn cover_path(&self, id: &str, revision: &str) -> Option<PathBuf> {
        uuid::Uuid::parse_str(id).ok()?;
        uuid::Uuid::parse_str(revision).ok()?;
        Some(self.cache.join(format!("{id}-{revision}.webp")))
    }

    pub fn cover(&self, id: &str, revision: &str) -> Option<Vec<u8>> {
        let path = self.cover_path(id, revision)?;
        let source = self.db.cover_source(id, revision).ok()?;
        if let Ok(bytes) = fs::read(&path) {
            return Some(bytes);
        }
        if Format::from_path(&source)? == Format::Pdf {
            return None;
        }

        let _guard = self.covers.lock().ok()?;
        if let Ok(bytes) = fs::read(&path) {
            return Some(bytes);
        }
        let page = ComicDocument::open(&source).ok()?.read_page(0).ok()?;
        let bytes = Self::resize_cover(&page.bytes)?;
        self.store_cover(&path, &bytes).ok();
        Some(bytes)
    }

    pub fn pdf_cover(&self, id: &str, revision: &str, bytes: &[u8]) -> Result<(), LibraryError> {
        let source = self.db.cover_source(id, revision)?;
        if Format::from_path(&source) != Some(Format::Pdf) {
            return Err(LibraryError::Unreadable);
        }
        let path = self
            .cover_path(id, revision)
            .ok_or(LibraryError::Unreadable)?;
        let validated =
            PageImage::from_bytes(bytes.to_vec()).map_err(|_| LibraryError::Unreadable)?;
        let cover = Self::resize_cover(&validated.bytes).ok_or(LibraryError::Unreadable)?;
        self.store_cover(&path, &cover)
    }

    fn resize_cover(bytes: &[u8]) -> Option<Vec<u8>> {
        let image = image::load_from_memory(bytes).ok()?.thumbnail(320, 480);
        let mut buffer = std::io::Cursor::new(Vec::new());
        image.write_to(&mut buffer, image::ImageFormat::WebP).ok()?;
        Some(buffer.into_inner())
    }

    fn store_cover(&self, path: &Path, bytes: &[u8]) -> Result<(), LibraryError> {
        let temporary = path.with_extension(uuid::Uuid::new_v4().to_string());
        let result = fs::write(&temporary, bytes).and_then(|()| fs::rename(&temporary, path));
        if result.is_err() {
            let _ = fs::remove_file(&temporary);
        }
        result.map_err(Into::into)
    }
}

fn library(app: &AppHandle) -> Arc<Library> {
    Arc::clone(&app.state::<Arc<Library>>())
}

#[tauri::command]
pub fn library_snapshot(app: AppHandle) -> Result<Snapshot, LibraryError> {
    library(&app).db.snapshot()
}

#[tauri::command]
pub async fn add_folder(app: AppHandle) -> Result<bool, LibraryError> {
    let window = app
        .get_webview_window("main")
        .ok_or(LibraryError::Unreadable)?;
    let dialog = app
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("Adicionar pasta à biblioteca");
    async_runtime::spawn_blocking(move || {
        let Some(selection) = dialog.blocking_pick_folder() else {
            return Ok(false);
        };
        let path = selection
            .into_path()
            .map_err(|_| LibraryError::Unreadable)?
            .canonicalize()?;
        let library = library(&app);
        let _scan = library.scan.lock().map_err(|_| LibraryError::Storage)?;
        library.scan_path(&path)?;
        Ok(true)
    })
    .await
    .map_err(|_| LibraryError::Storage)?
}

#[tauri::command]
pub async fn scan_folder(app: AppHandle, id: String) -> Result<(), LibraryError> {
    async_runtime::spawn_blocking(move || {
        let library = library(&app);
        let _scan = library.scan.lock().map_err(|_| LibraryError::Storage)?;
        library.scan_path(&library.db.root_path(&id)?)
    })
    .await
    .map_err(|_| LibraryError::Storage)?
}

#[tauri::command]
pub async fn remove_folder(app: AppHandle, id: String) -> Result<(), LibraryError> {
    async_runtime::spawn_blocking(move || {
        let library = library(&app);
        let _scan = library.scan.lock().map_err(|_| LibraryError::Storage)?;
        library.db.remove_root(&id)
    })
    .await
    .map_err(|_| LibraryError::Storage)?
}

#[tauri::command]
pub fn update_book(app: AppHandle, id: String, update: BookUpdate) -> Result<(), LibraryError> {
    library(&app).db.update_book(&id, update)
}

#[tauri::command]
pub fn get_preferences(
    app: AppHandle,
) -> Result<std::collections::BTreeMap<String, String>, LibraryError> {
    library(&app).db.preferences()
}

#[tauri::command]
pub fn set_preference(app: AppHandle, key: String, value: String) -> Result<(), LibraryError> {
    match (key.as_str(), value.as_str()) {
        ("theme", "dark" | "light")
        | ("view", "collection" | "recent" | "favorites")
        | ("mode", "paged" | "spread" | "webtoon")
        | ("spreadDirection", "ltr" | "rtl") => library(&app).db.preference(&key, &value),
        _ => Err(LibraryError::InvalidPreference),
    }
}
