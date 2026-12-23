mod cbz;

use std::{
    io,
    sync::{Arc, Mutex},
};

use serde::Serialize;
use tauri::{
    async_runtime,
    http::{header, Method, Request, Response, StatusCode},
    AppHandle, Manager,
};
use tauri_plugin_dialog::DialogExt;

use cbz::CbzDocument;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ReaderError {
    FileNotFound,
    UnreadableFile,
    UnsupportedFormat,
    InvalidArchive,
    ArchiveTooLarge,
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

struct PageImage {
    mime: &'static str,
    bytes: Vec<u8>,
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
    document: CbzDocument,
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
        .add_filter("Quadrinhos CBZ", &["cbz", "CBZ"]);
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
        let document = CbzDocument::open(&path)?;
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
