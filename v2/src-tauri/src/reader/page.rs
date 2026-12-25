use std::io::Cursor;

use image::{ImageFormat, ImageReader};

use super::ReaderError;

pub const MAX_PAGE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_PAGE_PIXELS: u64 = 24_000_000;

pub struct PageImage {
    pub mime: &'static str,
    pub bytes: Vec<u8>,
}

impl PageImage {
    pub fn from_bytes(bytes: Vec<u8>) -> Result<Self, ReaderError> {
        if bytes.len() as u64 > MAX_PAGE_BYTES {
            return Err(ReaderError::PageTooLarge);
        }
        let format = image::guess_format(&bytes).map_err(|_| ReaderError::InvalidPage)?;
        let mime = match format {
            ImageFormat::Jpeg => "image/jpeg",
            ImageFormat::Png => "image/png",
            ImageFormat::WebP => "image/webp",
            ImageFormat::Gif => "image/gif",
            ImageFormat::Bmp => "image/bmp",
            _ => return Err(ReaderError::InvalidPage),
        };
        let (width, height) = ImageReader::with_format(Cursor::new(&bytes), format)
            .into_dimensions()
            .map_err(|_| ReaderError::InvalidPage)?;
        if u64::from(width) * u64::from(height) > MAX_PAGE_PIXELS {
            return Err(ReaderError::PageTooLarge);
        }
        Ok(Self { mime, bytes })
    }
}

pub fn is_image_entry(name: &str) -> bool {
    let mut components = name.rsplit(['/', '\\']);
    let Some(file_name) = components.next() else {
        return false;
    };
    if file_name.starts_with('.')
        || components.any(|part| part.starts_with('.') || part == "__MACOSX")
    {
        return false;
    }
    let Some((_, extension)) = file_name.rsplit_once('.') else {
        return false;
    };
    ["jpg", "jpeg", "png", "webp", "gif", "bmp"]
        .iter()
        .any(|supported| extension.eq_ignore_ascii_case(supported))
}
