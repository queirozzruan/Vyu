use std::{fs::File, path::Path};

use rars::{
    output_links::is_legacy_symlink_member, Archive, ArchiveReadOptions, ArchiveReader, ErrorKind,
};

use super::{
    page::{is_image_entry, PageImage, MAX_PAGE_BYTES},
    ReaderError,
};

const MIB: u64 = 1024 * 1024;
const MAX_RAR_HEADERS: u64 = 10_000;
const MAX_RAR_HEADER_BYTES: u64 = 16 * MIB;
const MAX_RAR_WORKSPACE: u64 = 192 * MIB;
const MAX_RAR_DICTIONARY: u64 = 64 * MIB;
const MAX_SOLID_PREDECESSORS: u64 = 512 * MIB;

pub struct CbrDocument {
    archive: Archive,
    page_members: Vec<usize>,
}

impl CbrDocument {
    pub fn open(path: &Path) -> Result<Self, ReaderError> {
        let options = ArchiveReadOptions::new()
            .with_max_header_count(MAX_RAR_HEADERS)
            .with_max_header_bytes(MAX_RAR_HEADER_BYTES);
        let archive = ArchiveReader::read_reader_with_options(File::open(path)?, options).map_err(
            |error| match error.kind() {
                ErrorKind::PasswordRequired => ReaderError::ProtectedArchive,
                ErrorKind::ResourceLimit => ReaderError::ArchiveTooLarge,
                ErrorKind::Io => ReaderError::UnreadableFile,
                _ => ReaderError::InvalidArchive,
            },
        )?;
        if archive.is_volume() {
            return Err(ReaderError::MultiVolumeArchive);
        }

        let mut pages = Vec::new();
        for (index, member) in archive.member_refs().enumerate() {
            if member.is_split_before() || member.is_split_after() {
                return Err(ReaderError::MultiVolumeArchive);
            }
            if member.is_directory() || member.is_redirection() {
                continue;
            }
            let name = String::from_utf8_lossy(member.name_bytes());
            if !is_image_entry(&name) {
                continue;
            }
            let meta = member.to_owned().meta;
            if is_legacy_symlink_member(&meta) {
                continue;
            }
            if meta.is_encrypted {
                return Err(ReaderError::ProtectedArchive);
            }
            pages.push((name.into_owned(), index));
        }
        if pages.is_empty() {
            return Err(ReaderError::NoPages);
        }
        pages.sort_by(|(left, _), (right, _)| natord::compare_ignore_case(left, right));
        Ok(Self {
            archive,
            page_members: pages.into_iter().map(|(_, index)| index).collect(),
        })
    }

    pub fn page_count(&self) -> usize {
        self.page_members.len()
    }

    pub fn read_page(&self, index: usize) -> Result<PageImage, ReaderError> {
        let member = *self
            .page_members
            .get(index)
            .ok_or(ReaderError::PageNotFound)?;
        let options = ArchiveReadOptions::new()
            .with_max_member_output_bytes(MAX_PAGE_BYTES)
            .with_max_total_output_bytes(MAX_SOLID_PREDECESSORS + MAX_PAGE_BYTES)
            .with_solid_skip_budget(MAX_SOLID_PREDECESSORS)
            .with_max_reader_workspace_bytes(MAX_RAR_WORKSPACE)
            .with_max_rar50_dictionary_bytes(MAX_RAR_DICTIONARY)
            .with_strict_member_sizes(true);
        let bytes = self
            .archive
            .read_member_at_with_options(member, options)
            .map_err(|error| match error.kind() {
                ErrorKind::ResourceLimit => ReaderError::PageTooLarge,
                _ => ReaderError::InvalidPage,
            })?
            .ok_or(ReaderError::InvalidPage)?;
        PageImage::from_bytes(bytes)
    }
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use image::{DynamicImage, ImageFormat, Rgb, RgbImage};
    use rars::{ArchiveVersion, Builder};

    use super::*;

    fn png(color: [u8; 3]) -> Vec<u8> {
        let image = DynamicImage::ImageRgb8(RgbImage::from_pixel(12, 12, Rgb(color)));
        let mut output = Cursor::new(Vec::new());
        image.write_to(&mut output, ImageFormat::Png).unwrap();
        output.into_inner()
    }

    #[test]
    fn reads_cbr_pages_in_natural_order_across_solid_predecessors() {
        let directory = tempfile::tempdir().unwrap();
        let first = png([10, 20, 30]);
        let last = png([40, 50, 60]);
        for version in [ArchiveVersion::Rar29, ArchiveVersion::Rar50] {
            let path = directory.path().join("Capítulo.CBR");
            let mut builder = Builder::new(version).compression_level(Some(3)).solid(true);
            for (name, bytes) in [
                ("chapter/10.png", &last),
                ("chapter/2.PNG", &first),
                ("__MACOSX/0.png", &last),
            ] {
                builder
                    .add_bytes(name.as_bytes().to_vec(), bytes.clone(), None, None)
                    .unwrap();
            }
            builder.write_to_path(&path, None).unwrap();

            let document = CbrDocument::open(&path).unwrap();
            assert!(document.archive.is_solid());
            assert!(document.archive.member_refs().nth(1).unwrap().is_solid());
            assert_eq!(document.page_count(), 2);
            assert_eq!(document.read_page(0).unwrap().bytes, first);
            assert_eq!(document.read_page(1).unwrap().bytes, last);
            assert!(matches!(
                document.read_page(2),
                Err(ReaderError::PageNotFound)
            ));
        }
    }
}
