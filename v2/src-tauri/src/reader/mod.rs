mod cbr;
mod cbz;
mod page;

use std::{
    fs, io,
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

use self::{cbr::CbrDocument, cbz::CbzDocument, page::PageImage};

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

enum ComicDocument {
    Cbz(CbzDocument),
    Cbr(Box<CbrDocument>),
}

impl ComicDocument {
    fn open(path: &Path) -> Result<Self, ReaderError> {
        let extension = path
            .extension()
            .and_then(|value| value.to_str())
            .ok_or(ReaderError::UnsupportedFormat)?;
        if !fs::metadata(path)?.is_file() {
            return Err(ReaderError::UnreadableFile);
        }
        match extension.to_ascii_lowercase().as_str() {
            "cbz" => CbzDocument::open(path).map(Self::Cbz),
            "cbr" => CbrDocument::open(path).map(|document| Self::Cbr(Box::new(document))),
            _ => Err(ReaderError::UnsupportedFormat),
        }
    }

    fn page_count(&self) -> usize {
        match self {
            Self::Cbz(document) => document.page_count(),
            Self::Cbr(document) => document.page_count(),
        }
    }

    fn read_page(&self, index: usize) -> Result<PageImage, ReaderError> {
        match self {
            Self::Cbz(document) => document.read_page(index),
            Self::Cbr(document) => document.read_page(index),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedComic {
    session_id: String,
    title: String,
    page_count: usize,
}

struct Session {
    id: String,
    document: ComicDocument,
}

#[derive(Default)]
pub struct Reader(Mutex<Option<Session>>);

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
        .add_filter("Quadrinhos CBZ e CBR", &["cbz", "CBZ", "cbr", "CBR"]);
    async_runtime::spawn_blocking(move || {
        let Some(selection) = dialog.blocking_pick_file() else {
            return Ok(None);
        };
        let path = selection
            .into_path()
            .map_err(|_| ReaderError::UnreadableFile)?;
        let title = path
            .file_stem()
            .ok_or(ReaderError::UnreadableFile)?
            .to_string_lossy()
            .into_owned();
        let document = ComicDocument::open(&path)?;
        let session_id = uuid::Uuid::new_v4().to_string();
        let page_count = document.page_count();
        let reader = app.state::<Arc<Reader>>();
        *reader.0.lock().map_err(|_| ReaderError::Internal)? = Some(Session {
            id: session_id.clone(),
            document,
        });
        Ok(Some(OpenedComic {
            session_id,
            title,
            page_count,
        }))
    })
    .await
    .map_err(|_| ReaderError::Internal)?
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
        let active = self.0.lock().map_err(|_| ReaderError::Internal)?;
        let session = active
            .as_ref()
            .filter(|session| session.id == id)
            .ok_or(ReaderError::PageNotFound)?;
        session.document.read_page(index)
    }
}
