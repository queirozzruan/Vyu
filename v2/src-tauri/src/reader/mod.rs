mod cbr;
mod cbz;
mod page;

use std::{
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom},
    path::Path,
    sync::{Arc, Mutex},
};

use serde::Serialize;
use tauri::{
    async_runtime,
    http::{header, Method, Request, Response, StatusCode},
    AppHandle, Manager,
};
use tauri_plugin_dialog::DialogExt;

use crate::library::{Library, Position};

use self::{cbr::CbrDocument, cbz::CbzDocument};
pub use page::PageImage;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ReaderError {
    FileNotFound,
    UnreadableFile,
    UnsupportedFormat,
    InvalidArchive,
    ArchiveTooLarge,
    ProtectedArchive,
    MultiVolumeArchive,
    NoPages,
    PageNotFound,
    InvalidPage,
    PageTooLarge,
    Internal,
}

impl From<io::Error> for ReaderError {
    fn from(error: io::Error) -> Self {
        match error.kind() {
            io::ErrorKind::NotFound => Self::FileNotFound,
            _ => Self::UnreadableFile,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Cbz,
    Cbr,
    Pdf,
}

impl Format {
    pub fn from_path(path: &Path) -> Option<Self> {
        match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
            "cbz" => Some(Self::Cbz),
            "cbr" => Some(Self::Cbr),
            "pdf" => Some(Self::Pdf),
            _ => None,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Cbz => "cbz",
            Self::Cbr => "cbr",
            Self::Pdf => "pdf",
        }
    }
}

pub enum ComicDocument {
    Cbz(CbzDocument),
    Cbr(Box<CbrDocument>),
    Pdf(Mutex<File>, u64),
}

impl ComicDocument {
    pub fn open(path: &Path) -> Result<Self, ReaderError> {
        let format = Format::from_path(path).ok_or(ReaderError::UnsupportedFormat)?;
        let metadata = fs::metadata(path)?;
        if !metadata.is_file() {
            return Err(ReaderError::UnreadableFile);
        }
        match format {
            Format::Cbz => CbzDocument::open(path).map(Self::Cbz),
            Format::Cbr => CbrDocument::open(path).map(|document| Self::Cbr(Box::new(document))),
            Format::Pdf if metadata.len() > 0 => {
                Ok(Self::Pdf(Mutex::new(File::open(path)?), metadata.len()))
            }
            Format::Pdf => Err(ReaderError::InvalidArchive),
        }
    }

    fn pdf_bytes(&self) -> Option<u64> {
        match self {
            Self::Pdf(_, size) => Some(*size),
            _ => None,
        }
    }

    fn page_count(&self) -> usize {
        match self {
            Self::Cbz(document) => document.page_count(),
            Self::Cbr(document) => document.page_count(),
            Self::Pdf(_, _) => 0,
        }
    }

    pub fn read_page(&self, index: usize) -> Result<PageImage, ReaderError> {
        match self {
            Self::Cbz(document) => document.read_page(index),
            Self::Cbr(document) => document.read_page(index),
            Self::Pdf(_, _) => Err(ReaderError::PageNotFound),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedComic {
    session_id: String,
    title: String,
    page_count: usize,
    pdf_bytes: Option<u64>,
    position: Position,
}

struct Session {
    id: String,
    document: ComicDocument,
    book_id: String,
}

#[derive(Default)]
pub struct Reader(Mutex<Option<Arc<Session>>>);

#[tauri::command]
pub async fn open_comic(app: AppHandle) -> Result<Option<OpenedComic>, ReaderError> {
    let window = app
        .get_webview_window("main")
        .ok_or(ReaderError::Internal)?;
    let dialog = app
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("Abrir quadrinho")
        .add_filter(
            "Quadrinhos e PDF",
            &["cbz", "CBZ", "cbr", "CBR", "pdf", "PDF"],
        );
    async_runtime::spawn_blocking(move || {
        let Some(selection) = dialog.blocking_pick_file() else {
            return Ok(None);
        };
        let path = selection
            .into_path()
            .map_err(|_| ReaderError::UnreadableFile)?;
        open_path(&app, path).map(Some)
    })
    .await
    .map_err(|_| ReaderError::Internal)?
}

#[tauri::command]
pub async fn open_library_comic(app: AppHandle, id: String) -> Result<OpenedComic, ReaderError> {
    async_runtime::spawn_blocking(move || {
        let library = app.state::<Arc<Library>>();
        let path = library
            .db
            .book_path(&id)
            .map_err(|_| ReaderError::FileNotFound)?;
        open_path(&app, path)
    })
    .await
    .map_err(|_| ReaderError::Internal)?
}

fn open_path(app: &AppHandle, path: std::path::PathBuf) -> Result<OpenedComic, ReaderError> {
    let path = path.canonicalize()?;
    let title = path
        .file_stem()
        .ok_or(ReaderError::UnreadableFile)?
        .to_string_lossy()
        .into_owned();
    let document = ComicDocument::open(&path)?;
    let (book_id, position) = app
        .state::<Arc<Library>>()
        .db
        .open_book(&path)
        .map_err(|_| ReaderError::Internal)?;
    let session_id = uuid::Uuid::new_v4().to_string();
    let page_count = document.page_count();
    let pdf_bytes = document.pdf_bytes();
    let reader = app.state::<Arc<Reader>>();
    *reader.0.lock().map_err(|_| ReaderError::Internal)? = Some(Arc::new(Session {
        id: session_id.clone(),
        document,
        book_id,
    }));
    Ok(OpenedComic {
        session_id,
        title,
        page_count,
        pdf_bytes,
        position,
    })
}

#[tauri::command]
pub fn close_comic(app: AppHandle, session_id: String) -> Result<(), ReaderError> {
    let reader = app.state::<Arc<Reader>>();
    let mut current = reader.0.lock().map_err(|_| ReaderError::Internal)?;
    if current
        .as_ref()
        .is_some_and(|session| session.id == session_id)
    {
        current.take();
    }
    Ok(())
}

#[tauri::command]
pub fn save_progress(
    app: AppHandle,
    session_id: String,
    page: usize,
    count: usize,
    anchor: f64,
) -> Result<(), ReaderError> {
    let reader = app.state::<Arc<Reader>>();
    let session = reader.session(&session_id)?;
    let known = session.document.page_count();
    let count = if known > 0 { known } else { count };
    if count == 0
        || count > 20_000
        || page >= count
        || !anchor.is_finite()
        || !(0.0..=1.0).contains(&anchor)
    {
        return Err(ReaderError::PageNotFound);
    }
    app.state::<Arc<Library>>()
        .db
        .save_position(&session.book_id, page as u32, count as u32, anchor)
        .map_err(|_| ReaderError::Internal)
}

fn read_range(
    file: &mut File,
    size: u64,
    start: u64,
    end: u64,
) -> Result<tauri::ipc::Response, ReaderError> {
    const MAX_PDF_RANGE: u64 = 1024 * 1024;
    if start >= end || end > size || end - start > MAX_PDF_RANGE {
        return Err(ReaderError::PageNotFound);
    }
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = vec![0; (end - start) as usize];
    file.read_exact(&mut bytes)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn read_page_image(
    app: AppHandle,
    session_id: String,
    index: usize,
) -> Result<tauri::ipc::Response, ReaderError> {
    async_runtime::spawn_blocking(move || {
        let session = app.state::<Arc<Reader>>().session(&session_id)?;
        let page = session.document.read_page(index)?;
        Ok(tauri::ipc::Response::new(page.bytes))
    })
    .await
    .map_err(|_| ReaderError::Internal)?
}

#[tauri::command]
pub async fn read_pdf_range(
    app: AppHandle,
    session_id: String,
    start: u64,
    end: u64,
) -> Result<tauri::ipc::Response, ReaderError> {
    async_runtime::spawn_blocking(move || {
        let session = app.state::<Arc<Reader>>().session(&session_id)?;
        let ComicDocument::Pdf(file, size) = &session.document else {
            return Err(ReaderError::PageNotFound);
        };
        let mut file = file.lock().map_err(|_| ReaderError::Internal)?;
        read_range(&mut file, *size, start, end)
    })
    .await
    .map_err(|_| ReaderError::Internal)?
}

fn open_cover_pdf(app: &AppHandle, id: &str, revision: &str) -> Result<(File, u64), ReaderError> {
    let path = app
        .state::<Arc<Library>>()
        .db
        .cover_source(id, revision)
        .map_err(|_| ReaderError::FileNotFound)?;
    if Format::from_path(&path) != Some(Format::Pdf) {
        return Err(ReaderError::UnsupportedFormat);
    }
    let file = File::open(path)?;
    let size = file.metadata()?.len();
    Ok((file, size))
}

#[tauri::command]
pub async fn pdf_cover_size(
    app: AppHandle,
    id: String,
    revision: String,
) -> Result<u64, ReaderError> {
    async_runtime::spawn_blocking(move || {
        open_cover_pdf(&app, &id, &revision).map(|(_, size)| size)
    })
    .await
    .map_err(|_| ReaderError::Internal)?
}

#[tauri::command]
pub async fn read_pdf_cover_range(
    app: AppHandle,
    id: String,
    revision: String,
    start: u64,
    end: u64,
) -> Result<tauri::ipc::Response, ReaderError> {
    async_runtime::spawn_blocking(move || {
        let (mut file, size) = open_cover_pdf(&app, &id, &revision)?;
        read_range(&mut file, size, start, end)
    })
    .await
    .map_err(|_| ReaderError::Internal)?
}

#[tauri::command]
pub fn save_pdf_cover(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<(), ReaderError> {
    let id = request
        .headers()
        .get("x-vyu-book")
        .and_then(|value| value.to_str().ok())
        .ok_or(ReaderError::InvalidPage)?;
    let revision = request
        .headers()
        .get("x-vyu-revision")
        .and_then(|value| value.to_str().ok())
        .ok_or(ReaderError::InvalidPage)?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(ReaderError::InvalidPage);
    };
    if bytes.len() > 1024 * 1024 {
        return Err(ReaderError::InvalidPage);
    }
    app.state::<Arc<Library>>()
        .pdf_cover(id, revision, bytes)
        .map_err(|_| ReaderError::Internal)
}

impl Reader {
    pub fn serve_page(&self, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
        if request.method() != Method::GET {
            return Response::builder()
                .status(StatusCode::METHOD_NOT_ALLOWED)
                .header(header::ALLOW, "GET")
                .body(Vec::new())
                .expect("valid response");
        }

        let path = request.uri().path().trim_start_matches('/');
        match self.read_page(path) {
            Ok(page) => Response::builder()
                .header(header::CONTENT_TYPE, page.mime)
                .header(header::CACHE_CONTROL, "no-store")
                .header("X-Content-Type-Options", "nosniff")
                .body(page.bytes)
                .expect("valid image response"),
            Err(error) => {
                let status = match error {
                    ReaderError::PageNotFound => StatusCode::NOT_FOUND,
                    ReaderError::PageTooLarge => StatusCode::PAYLOAD_TOO_LARGE,
                    ReaderError::InvalidPage => StatusCode::UNPROCESSABLE_ENTITY,
                    _ => StatusCode::INTERNAL_SERVER_ERROR,
                };
                Response::builder()
                    .status(status)
                    .body(Vec::new())
                    .expect("valid error response")
            }
        }
    }

    fn read_page(&self, path: &str) -> Result<PageImage, ReaderError> {
        let (id, index) = path.split_once('/').ok_or(ReaderError::PageNotFound)?;
        let index = index.parse().map_err(|_| ReaderError::PageNotFound)?;
        self.session(id)?.document.read_page(index)
    }

    fn session(&self, id: &str) -> Result<Arc<Session>, ReaderError> {
        self.0
            .lock()
            .map_err(|_| ReaderError::Internal)?
            .as_ref()
            .filter(|session| session.id == id)
            .cloned()
            .ok_or(ReaderError::PageNotFound)
    }
}
