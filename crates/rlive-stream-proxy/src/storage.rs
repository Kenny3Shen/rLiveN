use std::path::{Path, PathBuf};
use std::sync::OnceLock;

static TEMP_DIRECTORY: OnceLock<PathBuf> = OnceLock::new();

/// 固定媒体临时目录，避免后台工作线程依赖线程本地的运行环境。
pub fn configure_temp_directory(directory: &Path) -> Result<(), String> {
    if !directory.is_absolute() {
        return Err("媒体临时目录必须是绝对路径".into());
    }
    let directory = directory.to_path_buf();
    match TEMP_DIRECTORY.set(directory) {
        Ok(()) => Ok(()),
        Err(requested) if TEMP_DIRECTORY.get() == Some(&requested) => Ok(()),
        Err(_) => Err("媒体临时目录已在本次进程中固定为其他位置".into()),
    }
}

pub fn media_temp_directory() -> PathBuf {
    TEMP_DIRECTORY.get().cloned().unwrap_or_else(std::env::temp_dir)
}

#[cfg(feature = "flv-remux")]
pub(crate) fn create_temp_directory(prefix: &str) -> std::io::Result<tempfile::TempDir> {
    tempfile::Builder::new().prefix(prefix).tempdir_in(media_temp_directory())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_relative_temp_directory() {
        assert!(configure_temp_directory(Path::new("cache")).is_err());
    }
}
