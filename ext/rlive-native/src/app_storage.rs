#[cfg(target_os = "android")]
use std::path::Path;
use std::path::PathBuf;
use std::sync::OnceLock;

use nsh_core::prelude::*;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct StoragePaths {
    data_dir: PathBuf,
    cache_dir: PathBuf,
}

static STORAGE_PATHS: OnceLock<StoragePaths> = OnceLock::new();

fn prepare(data_dir: Option<PathBuf>, cache_dir: Option<PathBuf>) -> Result<StoragePaths, String> {
    let data_dir = data_dir.ok_or("当前运行环境没有应用数据目录")?;
    let cache_dir = cache_dir.ok_or("当前运行环境没有应用缓存目录")?;
    if !data_dir.is_absolute() || !cache_dir.is_absolute() {
        return Err("应用数据和缓存目录必须是绝对路径".into());
    }
    std::fs::create_dir_all(&data_dir).map_err(|_| "无法创建应用数据目录")?;
    std::fs::create_dir_all(&cache_dir).map_err(|_| "无法创建应用缓存目录")?;
    Ok(StoragePaths {
        data_dir,
        cache_dir,
    })
}

fn install(paths: StoragePaths) -> Result<(), String> {
    match STORAGE_PATHS.set(paths) {
        Ok(()) => Ok(()),
        Err(requested) if STORAGE_PATHS.get() == Some(&requested) => Ok(()),
        Err(_) => Err("应用存储目录已在本次进程中固定为其他位置".into()),
    }
}

#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn initialize_from_engine() -> Result<(), String> {
    #[cfg(all(target_os = "android", debug_assertions))]
    let started = std::time::Instant::now();
    let paths = prepare(nsh_core::data_dir(), nsh_core::cache_dir())?;
    #[cfg(all(target_os = "android", debug_assertions))]
    let directories = started.elapsed();
    rlive_history::configure_data_directory(&paths.data_dir).map_err(|error| error.to_string())?;
    rlive_stream_proxy::configure_temp_directory(&paths.cache_dir)
        .map_err(|error| error.to_string())?;
    install(paths)?;
    #[cfg(all(target_os = "android", debug_assertions))]
    let database_started = std::time::Instant::now();
    let target = crate::store::creation_target();
    if let Some(path) = &target {
        crate::store::create_database(path).map_err(|error| error.to_string())?;
    }
    #[cfg(all(target_os = "android", debug_assertions))]
    log::info!(
        "AppStorage.initialize directories_us={} database_us={} created={} total_us={}",
        directories.as_micros(),
        database_started.elapsed().as_micros(),
        target.is_some(),
        started.elapsed().as_micros(),
    );
    Ok(())
}

pub(crate) fn initialize() -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        initialize_from_engine()
    }
    #[cfg(not(target_os = "android"))]
    {
        Ok(())
    }
}

#[cfg(target_os = "android")]
pub(crate) fn data_directory() -> Result<&'static Path, String> {
    STORAGE_PATHS
        .get()
        .map(|paths| paths.data_dir.as_path())
        .ok_or_else(|| "应用存储尚未初始化，请先调用 AppStorage.initialize()".into())
}

#[cfg(target_os = "android")]
pub(crate) fn cache_directory() -> Result<&'static Path, String> {
    STORAGE_PATHS
        .get()
        .map(|paths| paths.cache_dir.as_path())
        .ok_or_else(|| "应用存储尚未初始化，请先调用 AppStorage.initialize()".into())
}

/// 初始化 Android 的应用私有存储目录。
#[module]
pub struct AppStorage;

#[module]
impl AppStorage {
    /// 固定本次进程的数据库、缓存和媒体临时目录。
    ///
    /// 必须在引擎线程、任何业务读写之前同步调用；重复调用相同目录是幂等的。
    /// Windows 保留现有桌面存储位置，此方法直接成功返回。
    pub fn initialize() -> Result<(), String> {
        initialize()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_missing_and_relative_directories() {
        assert!(prepare(None, None).is_err());
        assert!(prepare(Some(PathBuf::from("files")), Some(PathBuf::from("/cache"))).is_err());
        assert!(prepare(Some(PathBuf::from("/files")), Some(PathBuf::from("cache"))).is_err());
    }

    #[test]
    fn initialization_rejects_a_different_directory() {
        let root = tempfile::tempdir().unwrap();
        let paths = StoragePaths {
            data_dir: root.path().join("files"),
            cache_dir: root.path().join("cache"),
        };
        install(paths.clone()).unwrap();
        install(paths.clone()).unwrap();
        assert!(
            install(StoragePaths {
                cache_dir: root.path().join("other"),
                ..paths
            })
            .is_err()
        );
    }

    #[test]
    fn accepts_absolute_directories() {
        let directory = tempfile::tempdir().unwrap();
        let data = directory.path().join("files");
        let cache = directory.path().join("cache");
        let prepared = prepare(Some(data.clone()), Some(cache.clone())).unwrap();
        assert_eq!(prepared.data_dir, data);
        assert_eq!(prepared.cache_dir, cache);
        assert!(data.is_dir());
        assert!(cache.is_dir());
    }

    #[cfg(not(target_os = "android"))]
    #[test]
    fn desktop_initialization_keeps_existing_storage() {
        assert!(initialize().is_ok());
    }
}
