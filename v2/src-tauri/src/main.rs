#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod reader;

use std::sync::Arc;

use reader::Reader;
use tauri::{
    async_runtime,
    http::{Response, StatusCode},
    Manager,
};

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Arc::new(Reader::default()))
        .invoke_handler(tauri::generate_handler![reader::open_comic])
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
            let reader = Arc::clone(&context.app_handle().state::<Arc<Reader>>());
            async_runtime::spawn_blocking(move || responder.respond(reader.serve_page(request)));
        })
        .run(tauri::generate_context!())
        .expect("failed to run Vyu");
}
