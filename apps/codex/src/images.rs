use crate::Result;
use base64::{Engine, engine::general_purpose::STANDARD};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::Path,
};
use tempfile::NamedTempFile;
use uuid::Uuid;

const MAX: usize = 5 * 1024 * 1024;

pub fn ensure(dir: &Path) -> Result<()> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    if let Err(e) = builder.create(dir)
        && e.kind() != std::io::ErrorKind::AlreadyExists
    {
        return Err("unsafe_directory");
    }
    let meta = fs::symlink_metadata(dir).map_err(|_| "unsafe_directory")?;
    if !meta.is_dir() {
        return Err("unsafe_directory");
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.uid() != rustix::process::geteuid().as_raw() || meta.mode() & 0o077 != 0 {
            return Err("unsafe_directory");
        }
    }
    Ok(())
}

fn jpeg(bytes: &[u8]) -> bool {
    bytes.starts_with(&[255, 216, 255]) && bytes.ends_with(&[255, 217])
}

pub fn reference(dir: &Path, name: &str) -> Result<String> {
    let (stem, ext) = name.rsplit_once('.').ok_or("invalid_reference")?;
    if !(1..=96).contains(&stem.len())
        || !stem
            .bytes()
            .all(|v| v.is_ascii_alphanumeric() || v == b'_' || v == b'-')
        || !matches!(ext.to_ascii_lowercase().as_str(), "jpg" | "jpeg" | "png")
    {
        return Err("invalid_reference");
    }
    ensure(dir)?;
    let mut options = File::options();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x00200000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    let file = options
        .open(dir.join(name))
        .map_err(|_| "invalid_reference")?;
    let meta = file.metadata().map_err(|_| "invalid_reference")?;
    if !meta.is_file() || meta.len() > MAX as u64 {
        return Err("invalid_reference");
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.nlink() != 1 || meta.uid() != rustix::process::geteuid().as_raw() {
            return Err("invalid_reference");
        }
    }
    #[cfg(windows)]
    if winapi_util::file::information(&file)
        .map_err(|_| "invalid_reference")?
        .number_of_links()
        != 1
    {
        return Err("invalid_reference");
    }
    let mut bytes = Vec::new();
    file.take(MAX as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "invalid_reference")?;
    if bytes.len() as u64 != meta.len() {
        return Err("invalid_reference");
    }
    let kind = if jpeg(&bytes) {
        "jpeg"
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") && bytes.ends_with(b"IEND\xaeB\x60\x82") {
        "png"
    } else {
        return Err("invalid_reference");
    };
    Ok(format!(
        "data:image/{kind};base64,{}",
        STANDARD.encode(bytes)
    ))
}

pub fn publish(dir: &Path, result: &str) -> Result<String> {
    if result.len() > MAX.div_ceil(3) * 4 {
        return Err("image_too_large");
    }
    let bytes = STANDARD.decode(result).map_err(|_| "invalid_image")?;
    if !jpeg(&bytes) || bytes.len() > MAX {
        return Err("invalid_image");
    }
    ensure(dir)?;
    let target = dir.join(format!("{}.jpg", Uuid::new_v4()));
    let path = target.to_str().ok_or("invalid_path")?;
    let mut file = NamedTempFile::new_in(dir).map_err(|_| "image_write_failed")?;
    file.write_all(&bytes)
        .and_then(|()| file.as_file().sync_all())
        .map_err(|_| "image_write_failed")?;
    file.persist_noclobber(&target)
        .map_err(|_| "image_write_failed")?;
    Ok(path.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn given_private_images_when_editing_then_read_one_owned_file_and_keep_the_original() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("images");
        let jpg = STANDARD.encode([255, 216, 255, 224, 1, 2, 3, 255, 217]);
        let first = publish(&dir, &jpg).unwrap();
        let name = Path::new(&first).file_name().unwrap().to_str().unwrap();
        assert_eq!(
            reference(&dir, name).unwrap(),
            format!("data:image/jpeg;base64,{jpg}")
        );
        assert_ne!(first, publish(&dir, &jpg).unwrap());
        assert_eq!(reference(&dir, "../escape.jpg"), Err("invalid_reference"));
        fs::hard_link(&first, dir.join("link.jpg")).unwrap();
        assert!(reference(&dir, name).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&first, dir.join("symlink.jpg")).unwrap();
            assert!(reference(&dir, "symlink.jpg").is_err());
        }
        assert!(publish(&dir, "YQ==").is_err());
        assert!(Path::new(&first).exists());
    }
}
