//! rLive 宿主共用的本地诊断日志文件与有界读取。

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use chrono::Local;
use serde::Serialize;

const CURRENT: &str = "rlive.log";
const PREVIOUS: &str = "rlive.previous.log";
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
const TAIL_BYTES: u64 = 256 * 1024;
pub const LOG_TIME_FORMAT: &str = "%Y-%m-%dT%H:%M:%S%.6f%:z";

#[derive(Debug, Serialize)]
pub struct LogFileContent {
    pub path: String,
    pub exists: bool,
    pub size_bytes: u64,
    pub truncated: bool,
    pub text: String,
}

#[derive(Debug, Serialize)]
pub struct AppLogSnapshot {
    pub directory: String,
    pub current: LogFileContent,
    pub previous: LogFileContent,
}

pub struct AppLog {
    directory: PathBuf,
    gate: Mutex<()>,
}

impl AppLog {
    pub fn new(directory: PathBuf) -> Self {
        Self {
            directory,
            gate: Mutex::new(()),
        }
    }

    pub fn directory(&self) -> &Path {
        &self.directory
    }

    pub fn ensure_directory(&self) -> io::Result<()> {
        fs::create_dir_all(&self.directory)
    }

    pub fn warn(&self, target: &'static str, message: &'static str) -> io::Result<()> {
        let line = format!(
            "{} WARN {target}: {message}\n",
            Local::now().format(LOG_TIME_FORMAT)
        );
        self.append(line.as_bytes())
    }

    pub fn live_start_stage(
        &self,
        phase: &'static str,
        elapsed_ms: u64,
        load_started_at: Option<u64>,
    ) -> io::Result<()> {
        let load = load_started_at
            .map(|unix_ms| format!("，加载起点 Unix 毫秒 {unix_ms}"))
            .unwrap_or_default();
        let line = format!(
            "{} INFO live-start: {phase}，相对耗时 {elapsed_ms} 毫秒{load}\n",
            Local::now().format(LOG_TIME_FORMAT)
        );
        self.append(line.as_bytes())
    }


    pub fn append(&self, entry: &[u8]) -> io::Result<()> {
        if entry.len() as u64 > MAX_FILE_BYTES {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "日志记录过长"));
        }
        let _guard = self.lock();
        self.ensure_directory()?;
        let current = self.directory.join(CURRENT);
        if current
            .metadata()
            .is_ok_and(|info| info.len().saturating_add(entry.len() as u64) > MAX_FILE_BYTES)
        {
            let previous = self.directory.join(PREVIOUS);
            remove_file(&previous)?;
            fs::rename(&current, previous)?;
        }
        OpenOptions::new()
            .create(true)
            .append(true)
            .open(current)?
            .write_all(entry)
    }

    pub fn snapshot(&self) -> AppLogSnapshot {
        let _guard = self.lock();
        AppLogSnapshot {
            directory: display_path(&self.directory),
            current: read_tail(&self.directory.join(CURRENT)),
            previous: read_tail(&self.directory.join(PREVIOUS)),
        }
    }

    pub fn clear(&self) -> io::Result<()> {
        let _guard = self.lock();
        remove_file(&self.directory.join(CURRENT))?;
        remove_file(&self.directory.join(PREVIOUS))
    }

    fn lock(&self) -> MutexGuard<'_, ()> {
        self.gate.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn remove_file(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

fn read_tail(path: &Path) -> LogFileContent {
    let mut tail = LogFileContent {
        path: display_path(path),
        exists: true,
        size_bytes: 0,
        truncated: false,
        text: String::new(),
    };
    let result = (|| {
        let mut file = File::open(path)?;
        tail.size_bytes = file.metadata()?.len();
        tail.truncated = tail.size_bytes > TAIL_BYTES;
        if tail.truncated {
            file.seek(SeekFrom::Start(tail.size_bytes - TAIL_BYTES))?;
        }
        let mut bytes = Vec::with_capacity(tail.size_bytes.min(TAIL_BYTES) as usize);
        file.take(TAIL_BYTES).read_to_end(&mut bytes)?;
        let text = String::from_utf8_lossy(&bytes);
        tail.text = if tail.truncated
            && let Some((_, complete)) = text.split_once('\n')
        {
            complete.to_owned()
        } else {
            text.into_owned()
        };
        Ok::<_, io::Error>(())
    })();
    match result {
        Err(error) if error.kind() == io::ErrorKind::NotFound => tail.exists = false,
        Err(error) => tail.text = format!("无法读取日志文件：{error}"),
        Ok(()) => {}
    }
    tail
}

fn display_path(path: &Path) -> String {
    let path = path.to_string_lossy();
    if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    path.strip_prefix(r"\\?\").unwrap_or(&path).to_owned()
}

#[cfg(test)]
mod tests {
    use super::{AppLog, CURRENT, MAX_FILE_BYTES, TAIL_BYTES};
    use std::fs;

    #[test]
    fn snapshot_reports_missing_log_files() {
        let parent = tempfile::tempdir().unwrap();
        let directory = parent.path().join("missing");
        let snapshot = AppLog::new(directory.clone()).snapshot();
        assert_eq!(snapshot.directory, super::display_path(&directory));
        assert!(!snapshot.current.exists);
        assert!(!snapshot.previous.exists);
        assert!(snapshot.current.text.is_empty());
    }

    #[test]
    fn rotation_bounds_the_tail_and_writing_resumes_after_clear() {
        let directory = tempfile::tempdir().unwrap();
        let log = AppLog::new(directory.path().into());
        let long_line = "诊断记录，轮转后只读取末尾。\n";
        let text = long_line.repeat((MAX_FILE_BYTES as usize).div_ceil(long_line.len()));
        fs::write(directory.path().join(CURRENT), &text).unwrap();
        log.append(b"current\n").unwrap();
        let snapshot = log.snapshot();
        assert_eq!(snapshot.current.text, "current\n");
        assert!(snapshot.previous.exists && snapshot.previous.truncated);
        assert_eq!(snapshot.previous.size_bytes, text.len() as u64);
        assert!(snapshot.previous.text.starts_with(long_line));
        assert!(snapshot.previous.text.len() <= TAIL_BYTES as usize);
        log.clear().unwrap();
        log.append(b"after clear\n").unwrap();
        let snapshot = log.snapshot();
        assert!(!snapshot.previous.exists);
        assert_eq!(snapshot.current.text, "after clear\n");
    }
}
