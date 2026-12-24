#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod library;
mod reader;

use std::{io, sync::Arc};

use library::Library;
use reader::Reader;
use tauri::{
    async_runtime,
    http::{header, Method, Response, StatusCode},
    Manager,
};
use tauri_plugin_opener::OpenerExt;

#[tauri::command]
fn open_support_link(app: tauri::AppHandle, link: &str) -> Result<(), String> {
    let url = match link {
        "author" => "https://github.com/queirozzruan",
        "support" => "https://www.buymeacoffee.com/queirozzruan",
        _ => return Err("Link indisponível.".to_owned()),
    };
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|error| error.to_string())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Arc::new(Reader::default()))
        .setup(|app| {
            let path = app.path();
            let library =
                Library::open(path.app_data_dir()?, path.app_cache_dir()?).map_err(|error| {
                    io::Error::other(format!("Erro ao abrir biblioteca: {error:?}"))
                })?;
            app.manage(Arc::new(library));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            reader::open_comic,
            reader::open_library_comic,
            reader::close_comic,
            reader::save_progress,
            reader::read_page_image,
            reader::read_pdf_range,
            reader::pdf_cover_size,
            reader::read_pdf_cover_range,
            reader::save_pdf_cover,
            library::library_snapshot,
            library::add_folder,
            library::scan_folder,
            library::remove_folder,
            library::update_book,
            library::get_preferences,
            library::set_preference,
            open_support_link
        ])
        .register_asynchronous_uri_scheme_protocol("vyu", |context, request, responder| {
            if context.webview_label() != "main" {
                responder.respond(
                    Response::builder()
                        .status(StatusCode::FORBIDDEN)
                        .body(Vec::new())
                        .expect("valid forbidden response"),
                );
                return;
            }
            let app = context.app_handle().clone();
            async_runtime::spawn_blocking(move || {
                let cover = request.uri().path().strip_prefix("/cover/");
                if let Some((id, revision)) = cover.and_then(|path| path.split_once('/')) {
                    let bytes = if request.method() == Method::GET {
                        app.state::<Arc<Library>>().cover(id, revision)
                    } else {
                        None
                    };
                    let response = match bytes {
                        Some(bytes) => Response::builder()
                            .header(header::CONTENT_TYPE, "image/webp")
                            .header(header::CACHE_CONTROL, "private, max-age=86400")
                            .body(bytes),
                        None => Response::builder()
                            .status(StatusCode::NOT_FOUND)
                            .header(header::CACHE_CONTROL, "no-store")
                            .body(Vec::new()),
                    };
                    responder.respond(response.expect("valid cover response"));
                } else {
                    responder.respond(app.state::<Arc<Reader>>().serve_page(request));
                }
            });
        })
        .run(tauri::generate_context!())
        .expect("failed to run Vyu");
}
