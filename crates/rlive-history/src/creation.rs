//! 新数据库的创建目标与路径安全检查。
//!
//! 只有在没有固定现有数据库、并且所有已知候选都没有占用时才给出创建目标。
//! 这里只做路径判断，不会创建文件或目录；真正的建库由调用方完成。

use std::io;
use std::path::{Path, PathBuf};

use crate::locations::{DATA_DIRECTORY, DATABASE_FILE, StorageEnvironment, database_candidates};
use crate::{HistoryError, Result};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EntryState {
    Missing,
    Directory,
    Other,
    Unknown,
}

/// 返回可以安全创建新数据库的绝对路径。
///
/// 已有数据库、空文件、坏库、多个默认候选、非普通文件、断链或无法确认权限
/// 时返回 `None`，调用方不得自行猜测其他位置。
pub fn resolve_creation_target() -> Option<PathBuf> {
    resolve(&StorageEnvironment::from_process())
}

/// 重新计算创建目标，并确认调用方给出的路径与之一致。
pub fn confirm_creation_path(expected: &Path) -> Result<PathBuf> {
    confirm_with(&StorageEnvironment::from_process(), expected)
}

pub(crate) fn resolve(environment: &StorageEnvironment) -> Option<PathBuf> {
    let (target, candidates) = if let Some(db_path) = &environment.db_path {
        let target = match directory_state(db_path) {
            EntryState::Missing => db_path.clone(),
            EntryState::Directory => db_path.join(DATABASE_FILE),
            EntryState::Other | EntryState::Unknown => return None,
        };
        let candidates = vec![target.clone()];
        (target, candidates)
    } else if let Some(data_dir) = &environment.data_dir {
        match directory_state(data_dir) {
            EntryState::Missing | EntryState::Directory => {
                let target = data_dir.join(DATABASE_FILE);
                let candidates = vec![target.clone()];
                (target, candidates)
            }
            EntryState::Other | EntryState::Unknown => return None,
        }
    } else if let Some(app_data) = &environment.candidates.app_data {
        let target = app_data.join(DATA_DIRECTORY).join(DATABASE_FILE);
        let candidates = database_candidates(&environment.candidates);
        (target, candidates)
    } else {
        return None;
    };

    if !target.is_absolute()
        || db_file_state(&target) != EntryState::Missing
        || !candidates
            .iter()
            .all(|path| db_file_state(path) == EntryState::Missing)
        || !parent_is_usable(&target)
    {
        return None;
    }

    Some(target)
}

pub(crate) fn confirm_with(environment: &StorageEnvironment, expected: &Path) -> Result<PathBuf> {
    if !expected.is_absolute() {
        return Err(HistoryError::new(
            "database_creation_path_invalid",
            format!("新数据库路径必须是绝对路径：{}", expected.display()),
        ));
    }

    let Some(target) = resolve(environment) else {
        return Err(HistoryError::new(
            "database_creation_unavailable",
            "当前没有可安全创建的新数据库位置；请检查已有数据库、默认候选和数据目录",
        ));
    };

    if target != expected {
        return Err(HistoryError::new(
            "database_creation_path_mismatch",
            format!(
                "新数据库路径与当前创建目标不一致：目标为 {}，请求为 {}",
                target.display(),
                expected.display()
            ),
        ));
    }

    Ok(target)
}

fn db_file_state(path: &Path) -> EntryState {
    match std::fs::symlink_metadata(path) {
        Ok(_) => return EntryState::Other,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(_) => return EntryState::Unknown,
    }

    for suffix in ["-wal", "-shm", "-journal"] {
        match std::fs::symlink_metadata(sidecar_path(path, suffix)) {
            Ok(_) => return EntryState::Other,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return EntryState::Unknown,
        }
    }

    EntryState::Missing
}

fn sidecar_path(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(suffix);
    PathBuf::from(name)
}

fn directory_state(path: &Path) -> EntryState {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_dir() => EntryState::Directory,
        Ok(metadata) if metadata.file_type().is_symlink() => match std::fs::metadata(path) {
            Ok(target) if target.is_dir() => EntryState::Directory,
            _ => EntryState::Other,
        },
        Ok(_) => EntryState::Other,
        Err(error) if error.kind() == io::ErrorKind::NotFound => EntryState::Missing,
        Err(_) => EntryState::Unknown,
    }
}

fn parent_is_usable(path: &Path) -> bool {
    let Some(mut current) = path.parent() else {
        return false;
    };

    loop {
        match directory_state(current) {
            EntryState::Directory => return directory_is_writable(current),
            EntryState::Missing => match current.parent() {
                Some(parent) => current = parent,
                None => return false,
            },
            EntryState::Other | EntryState::Unknown => return false,
        }
    }
}

fn directory_is_writable(path: &Path) -> bool {
    std::fs::metadata(path)
        .map(|metadata| !metadata.permissions().readonly())
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use crate::locations::CandidateEnvironment;
    use crate::test_support::TempDir;

    fn environment(db_path: Option<&Path>, data_dir: Option<&Path>) -> StorageEnvironment {
        StorageEnvironment {
            db_path: db_path.map(Path::to_path_buf),
            data_dir: data_dir.map(Path::to_path_buf),
            ..StorageEnvironment::default()
        }
    }

    fn automatic_environment(
        app_data: Option<PathBuf>,
        local_app_data: Option<PathBuf>,
    ) -> StorageEnvironment {
        StorageEnvironment {
            candidates: CandidateEnvironment {
                app_data,
                local_app_data,
                ..CandidateEnvironment::default()
            },
            ..StorageEnvironment::default()
        }
    }

    #[test]
    fn explicit_database_file_is_the_creation_target_when_missing() {
        let directory = TempDir::new();
        let target = directory.path().join("custom.db");
        let environment = environment(Some(&target), None);

        assert_eq!(resolve(&environment), Some(target));
    }

    #[test]
    fn explicit_database_directory_appends_the_database_file() {
        let directory = TempDir::new();
        let environment = environment(Some(directory.path()), None);

        assert_eq!(
            resolve(&environment),
            Some(directory.path().join(DATABASE_FILE))
        );
    }

    #[test]
    fn explicit_existing_database_blocks_creation() {
        let directory = TempDir::new();
        let target = directory.path().join("custom.db");
        fs::write(&target, []).unwrap();
        let environment = environment(Some(&target), None);

        assert_eq!(resolve(&environment), None);
        assert_eq!(fs::read(&target).unwrap(), Vec::<u8>::new());
    }

    #[test]
    fn sidecars_without_a_database_block_creation() {
        for suffix in ["-wal", "-shm", "-journal"] {
            let directory = TempDir::new();
            let target = directory.path().join("custom.db");
            fs::write(sidecar_path(&target, suffix), []).unwrap();
            let environment = environment(Some(&target), None);

            assert_eq!(resolve(&environment), None);
            assert!(!target.exists());
        }
    }

    #[test]
    fn data_dir_is_always_treated_as_a_directory() {
        let directory = TempDir::new();
        let data_dir = directory.path().join("profile");
        let environment = environment(None, Some(&data_dir));

        assert_eq!(resolve(&environment), Some(data_dir.join(DATABASE_FILE)));
    }

    #[test]
    fn data_dir_rejects_an_existing_file() {
        let directory = TempDir::new();
        let data_dir = directory.path().join("profile");
        fs::write(&data_dir, b"not a directory").unwrap();
        let environment = environment(None, Some(&data_dir));

        assert_eq!(resolve(&environment), None);
    }

    #[test]
    fn an_existing_database_inside_the_data_dir_blocks_creation() {
        let directory = TempDir::new();
        let data_dir = directory.path().join("profile");
        fs::create_dir_all(&data_dir).unwrap();
        fs::write(data_dir.join(DATABASE_FILE), []).unwrap();
        let environment = environment(None, Some(&data_dir));

        assert_eq!(resolve(&environment), None);
    }

    #[test]
    fn sidecars_inside_the_data_dir_block_creation() {
        let directory = TempDir::new();
        let data_dir = directory.path().join("profile");
        fs::create_dir_all(&data_dir).unwrap();
        let target = data_dir.join(DATABASE_FILE);
        fs::write(sidecar_path(&target, "-wal"), []).unwrap();
        let environment = environment(None, Some(&data_dir));

        assert_eq!(resolve(&environment), None);
        assert!(!target.exists());
    }

    #[test]
    fn automatic_target_uses_roaming_app_data_when_every_candidate_is_missing() {
        let directory = TempDir::new();
        let app_data = directory.path().join("AppData/Roaming");
        let environment = automatic_environment(Some(app_data.clone()), None);

        assert_eq!(
            resolve(&environment),
            Some(app_data.join("rliven").join(DATABASE_FILE))
        );
    }

    #[test]
    fn any_existing_default_candidate_blocks_automatic_creation() {
        let directory = TempDir::new();
        let app_data = directory.path().join("AppData/Roaming");
        let local = directory.path().join("AppData/Local");
        let existing = local.join("rLiveN").join(DATABASE_FILE);
        fs::create_dir_all(existing.parent().unwrap()).unwrap();
        fs::write(&existing, []).unwrap();
        let environment = automatic_environment(Some(app_data), Some(local));

        assert_eq!(resolve(&environment), None);
    }

    #[test]
    fn sidecars_at_a_default_candidate_block_automatic_creation() {
        let directory = TempDir::new();
        let app_data = directory.path().join("AppData/Roaming");
        let local = directory.path().join("AppData/Local");
        let candidate = local.join("rLiveN").join(DATABASE_FILE);
        fs::create_dir_all(candidate.parent().unwrap()).unwrap();
        fs::write(sidecar_path(&candidate, "-journal"), []).unwrap();
        let environment = automatic_environment(Some(app_data), Some(local));

        assert_eq!(resolve(&environment), None);
    }

    #[test]
    fn multiple_default_candidates_block_automatic_creation() {
        let directory = TempDir::new();
        let app_data = directory.path().join("AppData/Roaming");
        let local = directory.path().join("AppData/Local");
        for path in [
            app_data.join("rliven").join(DATABASE_FILE),
            local.join("rLiveN").join(DATABASE_FILE),
        ] {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, []).unwrap();
        }
        let environment = automatic_environment(Some(app_data), Some(local));

        assert_eq!(resolve(&environment), None);
    }

    #[test]
    fn candidate_below_a_regular_file_is_not_treated_as_missing() {
        let directory = TempDir::new();
        let blocker = directory.path().join("not-a-directory");
        fs::write(&blocker, b"file").unwrap();
        let environment = automatic_environment(
            Some(directory.path().join("AppData/Roaming")),
            Some(blocker.clone()),
        );

        assert_eq!(resolve(&environment), None);
    }

    #[test]
    fn a_relative_environment_path_is_not_a_creation_target() {
        let environment = environment(Some(Path::new("relative/rlive.db")), None);

        assert_eq!(resolve(&environment), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_broken_symlink_is_never_overwritten() {
        use std::os::unix::fs::symlink;

        let directory = TempDir::new();
        let link = directory.path().join("rlive.db");
        let missing = directory.path().join("missing.db");
        symlink(&missing, &link).unwrap();
        let environment = environment(Some(&link), None);

        assert_eq!(resolve(&environment), None);
        assert!(
            fs::symlink_metadata(&link)
                .unwrap()
                .file_type()
                .is_symlink()
        );
        assert!(!missing.exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_to_an_existing_file_blocks_creation() {
        use std::os::unix::fs::symlink;

        let directory = TempDir::new();
        let existing = directory.path().join("existing.db");
        fs::write(&existing, []).unwrap();
        let link = directory.path().join("rlive.db");
        symlink(&existing, &link).unwrap();
        let environment = environment(Some(&link), None);

        assert_eq!(resolve(&environment), None);
    }

    #[test]
    fn confirm_requires_an_absolute_path_and_the_exact_target() {
        let directory = TempDir::new();
        let target = directory.path().join("custom.db");
        let environment = environment(Some(&target), None);

        assert_eq!(confirm_with(&environment, &target).unwrap(), target.clone());
        assert_eq!(
            confirm_with(&environment, Path::new("relative.db"))
                .unwrap_err()
                .code(),
            "database_creation_path_invalid"
        );
        assert_eq!(
            confirm_with(&environment, &directory.path().join("other.db"))
                .unwrap_err()
                .code(),
            "database_creation_path_mismatch"
        );
    }

    #[test]
    fn confirm_reports_unavailable_when_an_existing_database_blocks_creation() {
        let directory = TempDir::new();
        let target = directory.path().join("custom.db");
        fs::write(&target, []).unwrap();
        let environment = environment(Some(&target), None);

        assert_eq!(
            confirm_with(&environment, &target).unwrap_err().code(),
            "database_creation_unavailable"
        );
    }
}
