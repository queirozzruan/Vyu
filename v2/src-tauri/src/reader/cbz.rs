use std::{
    fs::{self, File},
    io::{Cursor, Read},
    path::Path,
};

use flate2::read::DeflateDecoder;
use image::{ImageFormat, ImageReader};
use rawzip::{CompressionMethod, FileReader, ZipArchive, ZipArchiveEntryWayfinder};

use super::{PageImage, ReaderError};

const MAX_ARCHIVE_ENTRIES: u64 = 10_000;
const MAX_PAGE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_PAGE_PIXELS: u64 = 24_000_000;

struct PageEntry {
    location: ZipArchiveEntryWayfinder,
    compression: CompressionMethod,
    encrypted: bool,
}

pub struct CbzDocument {
    archive: ZipArchive<FileReader>,
    pages: Vec<PageEntry>,
}

impl CbzDocument {
    pub fn open(path: &Path) -> Result<Self, ReaderError> {
        if !path
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("cbz"))
        {
            return Err(ReaderError::UnsupportedFormat);
        }
        if !fs::metadata(path)?.is_file() {
            return Err(ReaderError::UnreadableFile);
        }
        let mut buffer = vec![0; rawzip::RECOMMENDED_BUFFER_SIZE];
        let archive = ZipArchive::from_file(File::open(path)?, &mut buffer)
            .map_err(|_| ReaderError::InvalidArchive)?;
        let expected_entries = archive.entries_hint();
        if expected_entries > MAX_ARCHIVE_ENTRIES {
            return Err(ReaderError::ArchiveTooLarge);
        }

        let mut pages = Vec::new();
        let mut entries = archive.entries(&mut buffer);
        let mut entry_count = 0;
        while let Some(entry) = entries
            .next_entry()
            .map_err(|_| ReaderError::InvalidArchive)?
        {
            entry_count += 1;
            if entry_count > expected_entries {
                return Err(ReaderError::InvalidArchive);
            }
            let name = String::from_utf8_lossy(entry.file_path().as_bytes());
            if !entry.is_dir() && !entry.mode().is_symlink() && is_image_entry(&name) {
                pages.push((
                    name.into_owned(),
                    PageEntry {
                        location: entry.wayfinder(),
                        compression: entry.compression_method(),
                        encrypted: entry.flags().is_encrypted(),
                    },
                ));
            }
        }
        if entry_count != expected_entries {
            return Err(ReaderError::InvalidArchive);
        }
        pages.sort_by(|(left_name, _), (right_name, _)| {
            natord::compare_ignore_case(left_name, right_name)
        });
        if pages.is_empty() {
            return Err(ReaderError::NoPages);
        }
        Ok(Self {
            archive,
            pages: pages.into_iter().map(|(_, page)| page).collect(),
        })
    }

    pub fn page_count(&self) -> usize {
        self.pages.len()
    }

    pub fn read_page(&self, index: usize) -> Result<PageImage, ReaderError> {
        let page = self.pages.get(index).ok_or(ReaderError::PageNotFound)?;
        if page.encrypted {
            return Err(ReaderError::InvalidPage);
        }
        if page.location.uncompressed_size_hint() > MAX_PAGE_BYTES
            || page.location.compressed_size_hint() > MAX_PAGE_BYTES
        {
            return Err(ReaderError::PageTooLarge);
        }

        let entry = self
            .archive
            .get_entry(page.location)
            .map_err(|_| ReaderError::InvalidPage)?;
        let mut bytes = Vec::new();
        let reader = entry.reader();
        match page.compression {
            CompressionMethod::STORE => entry
                .verifying_reader(reader)
                .take(MAX_PAGE_BYTES + 1)
                .read_to_end(&mut bytes),
            CompressionMethod::DEFLATE => entry
                .verifying_reader(DeflateDecoder::new(reader))
                .take(MAX_PAGE_BYTES + 1)
                .read_to_end(&mut bytes),
            _ => return Err(ReaderError::InvalidPage),
        }
        .map_err(|_| ReaderError::InvalidPage)?;
        if bytes.len() as u64 > MAX_PAGE_BYTES {
            return Err(ReaderError::PageTooLarge);
        }

        let format = image::guess_format(&bytes).map_err(|_| ReaderError::InvalidPage)?;
        let mime = match format {
            ImageFormat::Jpeg => "image/jpeg",
            ImageFormat::Png => "image/png",
            ImageFormat::WebP => "image/webp",
            ImageFormat::Gif => "image/gif",
            _ => return Err(ReaderError::InvalidPage),
        };
        let (width, height) = ImageReader::with_format(Cursor::new(&bytes), format)
            .into_dimensions()
            .map_err(|_| ReaderError::InvalidPage)?;
        if u64::from(width) * u64::from(height) > MAX_PAGE_PIXELS {
            return Err(ReaderError::PageTooLarge);
        }
        Ok(PageImage { mime, bytes })
    }
}

fn is_image_entry(name: &str) -> bool {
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
    ["jpg", "jpeg", "png", "webp", "gif"]
        .iter()
        .any(|supported| extension.eq_ignore_ascii_case(supported))
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use image::{DynamicImage, Rgb, RgbImage};
    use rawzip::ZipArchiveWriter;

    use super::*;

    fn png(color: [u8; 3]) -> Vec<u8> {
        let image = DynamicImage::ImageRgb8(RgbImage::from_pixel(1, 1, Rgb(color)));
        let mut output = Cursor::new(Vec::new());
        image.write_to(&mut output, ImageFormat::Png).unwrap();
        output.into_inner()
    }

    #[test]
    fn reads_pages_in_natural_order_and_keeps_duplicate_entries() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("Capítulo.CBZ");
        let mut archive = ZipArchiveWriter::new(File::create(&path).unwrap());
        let first = png([1, 0, 0]);
        let second = png([2, 0, 0]);
        let last = png([3, 0, 0]);
        for (name, bytes) in [
            ("capítulo/10.png", &last),
            ("capítulo/2.PNG", &first),
            ("capítulo/2.PNG", &second),
            ("__MACOSX/0.png", &last),
        ] {
            let (mut entry, config) = archive.new_file(name).start().unwrap();
            let mut writer = config.wrap(&mut entry);
            writer.write_all(bytes).unwrap();
            let (_, descriptor) = writer.finish().unwrap();
            entry.finish(descriptor).unwrap();
        }
        archive.finish().unwrap();

        let document = CbzDocument::open(&path).unwrap();
        assert_eq!(document.page_count(), 3);
        for (index, expected) in [first, second, last].into_iter().enumerate() {
            let page = document.read_page(index).unwrap();
            assert_eq!(page.mime, "image/png");
            assert_eq!(page.bytes, expected);
        }
        assert!(matches!(
            document.read_page(3),
            Err(ReaderError::PageNotFound)
        ));
    }
}
