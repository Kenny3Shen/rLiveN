use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use crate::{HistoryError, Result};

/// 直接指定 rLive 数据库文件的路径；优先于所有默认位置。
pub const DB_PATH_ENV: &str = "RLIVE_DB_PATH";
/// 指定包含 `rlive.db` 的 rLive 数据目录；始终按目录处理并追加 `rlive.db`。
pub const DATA_DIR_ENV: &str = "RLIVE_DATA_DIR";

pub(crate) const DATABASE_FILE: &str = "rlive.db";
pub(crate) const DATA_DIRECTORY: &str = "rliven";
const APPLICATION_DIRECTORY: &str = "rLiveN";

static CONFIGURED_DATA_DIRECTORY: OnceLock<PathBuf> = OnceLock::new();

/// 固化由宿主提供的数据目录，后续后台任务不再依赖线程本地环境。
///
/// Android 的 NSH 目录只能在引擎线程取得，而数据库访问发生在线程池；
/// 首次调用成功后会固定该目录，重复调用仅允许传入相同路径。
pub fn configure_data_directory(directory: &Path) -> Result<()> {
    if !directory.is_absolute() {
        return Err(HistoryError::new(
            "history_data_directory_invalid",
            "rLiveN 数据目录必须是绝对路径",
        ));
    }
    let directory = directory.to_path_buf();
    match CONFIGURED_DATA_DIRECTORY.set(directory) {
        Ok(()) => Ok(()),
        Err(requested) if CONFIGURED_DATA_DIRECTORY.get() == Some(&requested) => Ok(()),
        Err(_) => Err(HistoryError::new(
            "history_data_directory_conflict",
            "rLiveN 数据目录已在本次进程中固定为其他位置",
        )),
    }
}

fn configured_data_directory() -> Option<&'static Path> {
    CONFIGURED_DATA_DIRECTORY.get().map(PathBuf::as_path)
}

/// 解析现有 rLive 数据库。
///
/// 顺序是：显式路径、`RLIVE_DB_PATH`、`RLIVE_DATA_DIR`、当前可执行文件目录、
/// Windows 安装与回退数据目录。显式路径或 `RLIVE_DB_PATH` 指向目录时在其下
/// 查找 `rlive.db`；`RLIVE_DATA_DIR` 始终按目录处理并追加 `rlive.db`。自动
/// 候选必须唯一；同时存在多个数据库时返回 `history_database_ambiguous`，
/// 不会擅自选择一个 profile。所有路径都必须已经存在；本函数不会创建目录或
/// 数据库。
pub fn resolve_existing_database(explicit: Option<&Path>) -> Result<PathBuf> {
    if let Some(path) = explicit {
        return required_database(path);
    }
    resolve_existing_from(&StorageEnvironment::from_process())
}

pub(crate) fn resolve_existing_from(environment: &StorageEnvironment) -> Result<PathBuf> {
    if let Some(path) = &environment.db_path {
        return required_database(path);
    }
    if let Some(path) = &environment.data_dir {
        return required_database_in_directory(path);
    }

    let mut candidates = CandidatePaths::default();
    for path in database_candidates(&environment.candidates) {
        candidates.push(path);
    }

    select_existing_database(candidates.0)
}

fn select_existing_database(candidates: impl IntoIterator<Item = PathBuf>) -> Result<PathBuf> {
    let mut existing = Vec::new();
    for candidate in candidates {
        let database = as_database_path(candidate);
        if database.is_file() && !existing.contains(&database) {
            existing.push(database);
        }
    }

    match existing.len() {
        0 => Err(HistoryError::new(
            "history_database_missing",
            format!(
                "未找到现有 rLiveN 数据库。可在历史页创建，或用 {DB_PATH_ENV} / {DATA_DIR_ENV} 指向数据目录"
            ),
        )),
        1 => Ok(existing.remove(0)),
        _ => {
            let paths = existing
                .iter()
                .map(|path| format!("  {}", path.display()))
                .collect::<Vec<_>>()
                .join("\n");
            Err(HistoryError::new(
                "history_database_ambiguous",
                format!(
                    "发现多个现有 rLiveN 数据库，未自动选择，也未执行任何读写。请用 {DB_PATH_ENV} 指定要使用的数据库：\n{paths}"
                ),
            ))
        }
    }
}

fn required_database(path: &Path) -> Result<PathBuf> {
    required_existing_file(as_database_path(path.to_path_buf()))
}

fn required_database_in_directory(directory: &Path) -> Result<PathBuf> {
    required_existing_file(directory.join(DATABASE_FILE))
}

fn required_existing_file(database: PathBuf) -> Result<PathBuf> {
    if database.is_file() {
        Ok(database)
    } else {
        Err(HistoryError::new(
            "history_database_missing",
            format!("未找到现有 rLive 数据库：{}", database.display()),
        ))
    }
}

#[derive(Debug, Clone, Default)]
pub(crate) struct StorageEnvironment {
    pub db_path: Option<PathBuf>,
    pub data_dir: Option<PathBuf>,
    pub candidates: CandidateEnvironment,
}

impl StorageEnvironment {
    pub(crate) fn from_process() -> Self {
        if let Some(directory) = configured_data_directory() {
            return Self {
                data_dir: Some(directory.to_path_buf()),
                ..Self::default()
            };
        }
        #[cfg(target_os = "android")]
        {
            return Self::default();
        }
        #[cfg(not(target_os = "android"))]
        {
            Self {
                db_path: std::env::var_os(DB_PATH_ENV).map(PathBuf::from),
                data_dir: std::env::var_os(DATA_DIR_ENV).map(PathBuf::from),
                candidates: CandidateEnvironment::from_process(),
            }
        }
    }
}

#[derive(Debug, Clone, Default)]
pub(crate) struct CandidateEnvironment {
    pub executable: Option<PathBuf>,
    pub local_app_data: Option<PathBuf>,
    pub program_files: Option<PathBuf>,
    pub app_data: Option<PathBuf>,
    pub xdg_data_home: Option<PathBuf>,
    pub home: Option<PathBuf>,
}

#[cfg(not(target_os = "android"))]
impl CandidateEnvironment {
    pub(crate) fn from_process() -> Self {
        let executable = std::env::current_exe().ok();

        #[cfg(windows)]
        {
            Self {
                executable,
                local_app_data: std::env::var_os("LOCALAPPDATA").map(PathBuf::from),
                program_files: std::env::var_os("ProgramFiles").map(PathBuf::from),
                app_data: std::env::var_os("APPDATA").map(PathBuf::from),
                ..Self::default()
            }
        }

        #[cfg(not(windows))]
        {
            Self {
                executable,
                xdg_data_home: std::env::var_os("XDG_DATA_HOME").map(PathBuf::from),
                home: std::env::var_os("HOME").map(PathBuf::from),
                ..Self::default()
            }
        }
    }
}

fn as_database_path(path: PathBuf) -> PathBuf {
    if path.is_dir() {
        path.join(DATABASE_FILE)
    } else {
        path
    }
}

#[derive(Default)]
struct CandidatePaths(Vec<PathBuf>);

impl CandidatePaths {
    fn push(&mut self, path: PathBuf) {
        if !path.as_os_str().is_empty() && !self.0.contains(&path) {
            self.0.push(path);
        }
    }
}

pub(crate) fn database_candidates(environment: &CandidateEnvironment) -> Vec<PathBuf> {
    let mut paths = windows_databases(environment, APPLICATION_DIRECTORY, DATA_DIRECTORY);
    if let Some(directory) = executable_directory(environment)
        && !is_legacy_directory(&directory, environment)
    {
        paths.insert(0, directory.join(DATABASE_FILE));
    }
    if let Some(xdg_data_home) = &environment.xdg_data_home {
        paths.push(xdg_data_home.join(DATA_DIRECTORY).join(DATABASE_FILE));
    }
    if let Some(home) = &environment.home {
        paths.push(
            home.join(".local/share")
                .join(DATA_DIRECTORY)
                .join(DATABASE_FILE),
        );
    }
    paths
}

fn windows_databases(
    environment: &CandidateEnvironment,
    application: &str,
    data: &str,
) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Some(local) = &environment.local_app_data {
        paths.push(local.join(application).join(DATABASE_FILE));
        paths.push(local.join("Programs").join(application).join(DATABASE_FILE));
    }
    if let Some(program_files) = &environment.program_files {
        paths.push(program_files.join(application).join(DATABASE_FILE));
    }
    if let Some(app_data) = &environment.app_data {
        paths.push(app_data.join(data).join(DATABASE_FILE));
    }
    paths
}

fn executable_directory(environment: &CandidateEnvironment) -> Option<PathBuf> {
    executable_data_directory(environment.executable.as_deref()?)
}

fn is_legacy_directory(directory: &Path, environment: &CandidateEnvironment) -> bool {
    directory.join("rlive.exe").is_file()
        || windows_databases(environment, "rLive", "rlive")
            .iter()
            .any(|path| path.parent() == Some(directory))
}

pub(crate) fn legacy_database(environment: &StorageEnvironment) -> Result<Option<PathBuf>> {
    if environment.db_path.is_some() || environment.data_dir.is_some() {
        return Ok(None);
    }
    let candidates = &environment.candidates;
    let mut paths = windows_databases(candidates, "rLive", "rlive");
    if let Some(directory) = executable_directory(candidates)
        && directory.join("rlive.exe").is_file()
    {
        paths.push(directory.join(DATABASE_FILE));
    }
    let unavailable = || {
        HistoryError::new(
            "database_migration_source",
            "无法确认旧版 rLive 数据库位置，请检查文件类型和访问权限",
        )
    };
    let mut source = None;
    for path in paths {
        if !path.is_absolute() {
            continue;
        }
        match std::fs::symlink_metadata(&path) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Ok(metadata) if metadata.is_file() => {}
            _ => return Err(unavailable()),
        }
        let path = path.canonicalize().map_err(|_| unavailable())?;
        if source.as_ref().is_some_and(|existing| existing != &path) {
            return Err(HistoryError::new(
                "database_migration_ambiguous",
                "发现多个旧版 rLive 数据库，请按用户指南手动迁移要保留的数据库",
            ));
        }
        source = Some(path);
    }
    Ok(source)
}

fn executable_data_directory(executable: &Path) -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    if let Some(bundle) = executable.ancestors().find(|ancestor| {
        ancestor
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| extension.eq_ignore_ascii_case("app"))
    }) {
        return bundle.parent().map(Path::to_path_buf);
    }
    executable.parent().map(Path::to_path_buf)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{TempDir, create_database};

    #[test]
    fn a_directory_resolves_to_its_database_file() {
        let directory = TempDir::new();
        let path = as_database_path(directory.path().to_path_buf());
        assert_eq!(path, directory.path().join(DATABASE_FILE));
    }

    #[test]
    fn a_file_path_is_kept() {
        let path = as_database_path(PathBuf::from("/tmp/rlive.db"));
        assert_eq!(path, PathBuf::from("/tmp/rlive.db"));
    }

    #[test]
    fn one_existing_database_is_selected() {
        let directory = TempDir::new();
        let database = directory.path().join(DATABASE_FILE);
        create_database(&database).unwrap();

        let selected =
            select_existing_database([directory.path().to_path_buf(), PathBuf::from("/missing")])
                .unwrap();
        assert_eq!(selected, database);
    }

    #[test]
    fn multiple_existing_databases_are_never_selected_implicitly() {
        let first = TempDir::new();
        let second = TempDir::new();
        let first_database = first.path().join(DATABASE_FILE);
        let second_database = second.path().join(DATABASE_FILE);
        create_database(&first_database).unwrap();
        create_database(&second_database).unwrap();

        let error = select_existing_database([first_database.clone(), second_database.clone()])
            .unwrap_err();
        assert_eq!(error.code(), "history_database_ambiguous");
        assert!(
            error
                .message()
                .contains(&first_database.display().to_string())
        );
        assert!(
            error
                .message()
                .contains(&second_database.display().to_string())
        );
    }

    #[test]
    fn an_uninitialized_database_still_makes_multiple_candidates_ambiguous() {
        let initialized = TempDir::new();
        let uninitialized = TempDir::new();
        let initialized_database = initialized.path().join(DATABASE_FILE);
        let uninitialized_database = uninitialized.path().join(DATABASE_FILE);
        create_database(&initialized_database).unwrap();
        std::fs::write(&uninitialized_database, []).unwrap();

        let error =
            select_existing_database([initialized_database, uninitialized_database]).unwrap_err();
        assert_eq!(error.code(), "history_database_ambiguous");
    }

    #[test]
    fn an_explicit_database_does_not_fall_back_or_scan_candidates() {
        let directory = TempDir::new();
        let database = directory.path().join(DATABASE_FILE);
        create_database(&database).unwrap();
        let missing = directory.path().join("missing").join(DATABASE_FILE);

        assert_eq!(
            resolve_existing_database(Some(&database)).unwrap(),
            database
        );
        assert_eq!(
            resolve_existing_database(Some(&missing))
                .unwrap_err()
                .code(),
            "history_database_missing"
        );
    }

    #[test]
    fn no_existing_database_reports_missing_without_creating_anything() {
        let directory = TempDir::new();
        let error = select_existing_database([directory.path().join(DATABASE_FILE)]).unwrap_err();
        assert_eq!(error.code(), "history_database_missing");
        assert!(!directory.path().join(DATABASE_FILE).exists());
    }

    #[test]
    fn read_and_creation_share_the_same_windows_candidate_directories() {
        let environment = CandidateEnvironment {
            executable: Some(PathBuf::from("/app/rlive.exe")),
            local_app_data: Some(PathBuf::from("/local")),
            program_files: Some(PathBuf::from("/programs")),
            app_data: Some(PathBuf::from("/roaming")),
            ..CandidateEnvironment::default()
        };

        assert_eq!(
            database_candidates(&environment),
            vec![
                PathBuf::from("/app").join(DATABASE_FILE),
                PathBuf::from("/local").join("rLiveN").join(DATABASE_FILE),
                PathBuf::from("/local")
                    .join("Programs")
                    .join("rLiveN")
                    .join(DATABASE_FILE),
                PathBuf::from("/programs")
                    .join("rLiveN")
                    .join(DATABASE_FILE),
                PathBuf::from("/roaming").join("rliven").join(DATABASE_FILE),
            ]
        );
    }

    #[test]
    fn configured_data_directory_is_not_overridden_by_legacy_candidates() {
        let directory = TempDir::new();
        let data_dir = directory.path().join("private/files");
        std::fs::create_dir_all(&data_dir).unwrap();
        let database = data_dir.join(DATABASE_FILE);
        create_database(&database).unwrap();
        let legacy = directory.path().join("legacy.db");
        create_database(&legacy).unwrap();
        let environment = StorageEnvironment {
            data_dir: Some(data_dir),
            candidates: CandidateEnvironment {
                local_app_data: Some(directory.path().to_path_buf()),
                ..CandidateEnvironment::default()
            },
            ..StorageEnvironment::default()
        };

        assert_eq!(resolve_existing_from(&environment).unwrap(), database);
        assert_eq!(legacy_database(&environment).unwrap(), None);
    }

    #[test]
    fn data_dir_always_looks_for_rlive_db_inside_the_directory() {
        let directory = TempDir::new();
        let data_dir = directory.path().join("profile");
        std::fs::create_dir_all(&data_dir).unwrap();
        let database = data_dir.join(DATABASE_FILE);
        create_database(&database).unwrap();
        let environment = StorageEnvironment {
            data_dir: Some(data_dir.clone()),
            ..StorageEnvironment::default()
        };

        assert_eq!(resolve_existing_from(&environment).unwrap(), database);
    }

    #[test]
    fn data_dir_is_never_used_as_the_database_file_itself() {
        let directory = TempDir::new();
        let file = directory.path().join(DATABASE_FILE);
        create_database(&file).unwrap();
        let environment = StorageEnvironment {
            data_dir: Some(file.clone()),
            ..StorageEnvironment::default()
        };

        assert_eq!(
            resolve_existing_from(&environment).unwrap_err().code(),
            "history_database_missing"
        );
    }
}
