fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&[
        "open_comic",
        "open_library_comic",
        "close_comic",
        "save_progress",
        "read_page_image",
        "read_pdf_range",
        "pdf_cover_size",
        "read_pdf_cover_range",
        "save_pdf_cover",
        "library_snapshot",
        "add_folder",
        "scan_folder",
        "remove_folder",
        "update_book",
        "get_preferences",
        "set_preference",
        "open_support_link",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("failed to configure the Tauri application");
}
