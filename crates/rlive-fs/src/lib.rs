use std::ffi::OsString;
use std::fs::{self, OpenOptions};
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};

fn recoverable_sidecars(path: &Path) -> io::Result<(PathBuf, PathBuf)> {
    let file_name = path
        .file_name()
        .ok_or_else(|| io::Error::new(ErrorKind::InvalidInput, "配置文件名无效"))?;
    let mut temporary_name = OsString::from(file_name);
    temporary_name.push(".tmp");
    let mut backup_name = OsString::from(file_name);
    backup_name.push(".bak");
    Ok((
        path.with_file_name(temporary_name),
        path.with_file_name(backup_name),
    ))
}

fn read_optional_file(path: &Path) -> io::Result<Option<Vec<u8>>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn remove_file_if_present(path: &Path) -> io::Result<bool> {
    match fs::remove_file(path) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

#[cfg(unix)]
fn sync_parent_directory(path: &Path) -> io::Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::new(ErrorKind::InvalidInput, "配置目录无效"))?;
    fs::File::open(parent)?.sync_all()
}

#[cfg(not(unix))]
fn sync_parent_directory(_path: &Path) -> io::Result<()> {
    Ok(())
}

/// 完成或回滚被中断的同目录替换。有效的目标文件表示替换已提交；
/// 否则有效的备份文件优先于未提交的临时文件。
pub fn recover_recoverable_file(path: &Path, validate: impl Fn(&[u8]) -> bool) -> io::Result<()> {
    let (temporary, backup) = recoverable_sidecars(path)?;
    let target_bytes = read_optional_file(path)?;
    if target_bytes.as_deref().is_some_and(&validate) {
        let changed = remove_file_if_present(&temporary).unwrap_or(false)
            | remove_file_if_present(&backup).unwrap_or(false);
        if changed {
            let _ = sync_parent_directory(path);
        }
        return Ok(());
    }

    let backup_bytes = read_optional_file(&backup)?;
    if backup_bytes.as_deref().is_some_and(&validate) {
        remove_file_if_present(path)?;
        fs::rename(&backup, path)?;
        remove_file_if_present(&temporary)?;
        sync_parent_directory(path)?;
        return Ok(());
    }

    let temporary_bytes = read_optional_file(&temporary)?;
    if temporary_bytes.as_deref().is_some_and(&validate) {
        remove_file_if_present(path)?;
        remove_file_if_present(&backup)?;
        fs::rename(&temporary, path)?;
        sync_parent_directory(path)?;
        return Ok(());
    }

    if target_bytes.is_some() || temporary_bytes.is_some() || backup_bytes.is_some() {
        return Err(io::Error::new(
            ErrorKind::InvalidData,
            format!("配置文件及其事务侧文件均无有效内容: {}", path.display()),
        ));
    }
    Ok(())
}

/// 以原子替换的方式发布已落盘的临时文件（Unix），
/// 在 Windows 无法直接改名覆盖目标时使用可恢复的备份事务。
pub fn write_recoverable_file(
    path: &Path,
    bytes: &[u8],
    validate: impl Fn(&[u8]) -> bool,
) -> io::Result<()> {
    recover_recoverable_file(path, &validate)?;
    let (temporary, backup) = recoverable_sidecars(path)?;
    remove_file_if_present(&temporary)?;

    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&temporary)?;
    if let Err(error) = file.write_all(bytes).and_then(|_| file.sync_all()) {
        drop(file);
        let _ = remove_file_if_present(&temporary);
        return Err(error);
    }
    drop(file);

    publish_temporary_file(path, &temporary, &backup)
}

#[cfg(unix)]
fn publish_temporary_file(path: &Path, temporary: &Path, _backup: &Path) -> io::Result<()> {
    if let Err(error) = fs::rename(temporary, path) {
        let _ = remove_file_if_present(temporary);
        return Err(error);
    }
    sync_parent_directory(path)
}

#[cfg(not(unix))]
fn publish_temporary_file(path: &Path, temporary: &Path, backup: &Path) -> io::Result<()> {
    let had_target = path.exists();
    if had_target && let Err(error) = fs::rename(path, backup) {
        let _ = remove_file_if_present(temporary);
        return Err(error);
    }
    if let Err(error) = fs::rename(temporary, path) {
        if had_target && let Err(rollback_error) = fs::rename(backup, path) {
            return Err(io::Error::new(
                error.kind(),
                format!("发布配置失败: {error}; 恢复原配置失败: {rollback_error}"),
            ));
        }
        let _ = remove_file_if_present(temporary);
        return Err(error);
    }
    sync_parent_directory(path)?;
    let _ = remove_file_if_present(backup);
    let _ = sync_parent_directory(path);
    Ok(())
}

/// 把原生文件系统路径转换为 IPC 与 JSON 使用的稳定形式。
/// `canonicalize` 在 Windows 上返回 verbatim 路径（`\\?\C:\...` 或
/// `\\?\UNC\server\share`），原生对话框和 Web UI 都不应暴露这种形式。
/// 进程内部的调用方仍可保留规范化后的 `PathBuf`。
pub fn path_to_string(path: &Path) -> String {
    strip_windows_verbatim_prefix(&path.to_string_lossy())
}

fn strip_windows_verbatim_prefix(path: &str) -> String {
    if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    path.strip_prefix(r"\\?\").unwrap_or(path).to_owned()
}

#[cfg(test)]
mod tests {
    use super::strip_windows_verbatim_prefix;

    #[test]
    fn strips_windows_drive_verbatim_prefix() {
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\F:\rlive-replay"),
            r"F:\rlive-replay"
        );
    }

    #[test]
    fn converts_windows_verbatim_unc_to_regular_unc() {
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\UNC\server\share\rLive"),
            r"\\server\share\rLive"
        );
    }

    #[test]
    fn preserves_regular_paths() {
        assert_eq!(
            strip_windows_verbatim_prefix(r"C:\Users\tester\rLive"),
            r"C:\Users\tester\rLive"
        );
        assert_eq!(strip_windows_verbatim_prefix("/tmp/rlive"), "/tmp/rlive");
    }
}
