//! 下载目录内的稳定标识、文件名和回放路径约束。

use std::path::{Path, PathBuf};

use crate::{DownloadError, DownloadResult};

pub(crate) const ENTRY_FILE: &str = "entry.json";
pub(crate) const VIDEO_PART: &str = "video.part";
pub(crate) const AUDIO_PART: &str = "audio.part";
pub(crate) const OUTPUT_PART: &str = "output.part";
pub(crate) const VIDEO_EXTENSION: &str = ".mp4";
const MAX_FILE_NAME_BYTES: usize = 255;
const MAX_FILE_STEM_BYTES: usize = MAX_FILE_NAME_BYTES - VIDEO_EXTENSION.len();
const MAX_TITLE_CHARS: usize = 80;
const MAX_ID_BYTES: usize = 96;
const MAX_KIND_BYTES: usize = 16;
const MAX_CONTENT_ID_BYTES: usize = 64;
const MAX_PART_ID_BYTES: usize = 32;

pub(crate) fn safe_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_ID_BYTES
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

pub(crate) fn validate_identity(kind: &str, content_id: &str, part_id: &str) -> DownloadResult<()> {
    let invalid = |message: &str| DownloadError::new("download_invalid_request", message);
    if kind.is_empty() || kind.len() > MAX_KIND_BYTES || !safe_id(kind) {
        return Err(invalid("下载类型无效"));
    }
    if content_id.is_empty() || content_id.len() > MAX_CONTENT_ID_BYTES || !safe_id(content_id) {
        return Err(invalid("视频标识无效"));
    }
    if part_id.is_empty() || part_id.len() > MAX_PART_ID_BYTES || !safe_id(part_id) {
        return Err(invalid("分 P 标识无效"));
    }
    Ok(())
}

pub(crate) fn item_id(kind: &str, content_id: &str, part_id: &str) -> String {
    format!("{kind}-{content_id}-{part_id}")
}

pub(crate) fn safe_file_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_FILE_NAME_BYTES
        && !value.contains('/')
        && !value.contains('\\')
        && !value.chars().any(char::is_control)
}

/// 成片文件名：去掉跨平台非法字符与控制字符，保留中文标题。
pub(crate) fn safe_video_file_name(title: &str, fallback_id: &str) -> String {
    let mut stem = String::with_capacity(title.len());
    for ch in title.chars() {
        if ch.is_control() || matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
            stem.push('_');
        } else {
            stem.push(ch);
        }
    }
    let stem = stem.trim().trim_matches('.').trim();
    let mut stem: String = stem.chars().take(MAX_TITLE_CHARS).collect();
    stem = stem.trim_end_matches([' ', '.']).to_string();
    if stem.is_empty() {
        stem = fallback_id.to_string();
    }
    if windows_reserved_device_name(&stem) {
        stem.insert(0, '_');
    }
    let stem = truncate_utf8_bytes(&stem, MAX_FILE_STEM_BYTES)
        .trim_end_matches([' ', '.'])
        .to_string();
    format!("{stem}{VIDEO_EXTENSION}")
}

fn windows_reserved_device_name(stem: &str) -> bool {
    let base = stem.split('.').next().unwrap_or(stem).trim_end();
    matches!(
        base.to_ascii_uppercase().as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

fn truncate_utf8_bytes(value: &str, max_bytes: usize) -> &str {
    if value.len() <= max_bytes {
        return value;
    }
    let mut end = max_bytes;
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    &value[..end]
}

pub(crate) fn is_mp4_file(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("mp4"))
}

/// 确认 `id` 对应的是下载根目录下的普通目录，且不是符号链接。
pub(crate) fn item_directory(root: &Path, id: &str) -> DownloadResult<PathBuf> {
    if !safe_id(id) {
        return Err(missing());
    }
    let task_dir = root.join(id);
    let metadata = std::fs::symlink_metadata(&task_dir).map_err(|_| missing())?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(missing());
    }
    let canonical_root = std::fs::canonicalize(root).map_err(|_| missing())?;
    let canonical_dir = std::fs::canonicalize(&task_dir).map_err(|_| missing())?;
    if canonical_dir.parent() != Some(canonical_root.as_path()) {
        return Err(missing());
    }
    Ok(canonical_dir)
}

/// 确认文件位于该下载条目的目录内，并满足调用方给出的扩展名约束。
pub(crate) fn validated_file(
    root: &Path,
    id: &str,
    file: &Path,
    allowed: impl Fn(&Path) -> bool,
) -> DownloadResult<PathBuf> {
    let canonical_dir = item_directory(root, id)?;
    let metadata = std::fs::symlink_metadata(file).map_err(|_| missing())?;
    if metadata.file_type().is_symlink() || !metadata.is_file() || !allowed(file) {
        return Err(missing());
    }
    let canonical_file = std::fs::canonicalize(file).map_err(|_| missing())?;
    if canonical_file.parent() != Some(canonical_dir.as_path()) {
        return Err(missing());
    }
    Ok(canonical_file)
}

pub(crate) fn missing() -> DownloadError {
    DownloadError::new("download_missing", "下载文件已被移动或删除")
}

pub(crate) fn remove_partial_tracks(dir: &Path) -> std::io::Result<()> {
    for path in [
        dir.join(VIDEO_PART),
        dir.join(AUDIO_PART),
        dir.join(OUTPUT_PART),
    ] {
        match std::fs::remove_file(path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{safe_file_name, safe_id, safe_video_file_name, validate_identity};

    #[test]
    fn identities_reject_path_components() {
        assert!(safe_id("BV1xx411c7mD"));
        assert!(safe_id("ep-123_4"));
        assert!(!safe_id("../x"));
        assert!(!safe_id("a/b"));
        assert!(validate_identity("ugc", "BV1xx411c7mD", "123").is_ok());
        assert!(validate_identity("ugc", "../BV1", "123").is_err());
    }

    #[test]
    fn video_names_stay_inside_the_download_directory() {
        assert_eq!(
            safe_video_file_name("样例：第 1 集?", "fallback"),
            "样例：第 1 集_.mp4"
        );
        assert_eq!(safe_video_file_name("CON", "fallback"), "_CON.mp4");
        assert_eq!(safe_video_file_name("...", "fallback"), "fallback.mp4");
        assert!(safe_file_name("样例.mp4"));
        assert!(!safe_file_name("../样例.mp4"));
    }
}
