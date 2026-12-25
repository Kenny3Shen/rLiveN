use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::model::{DownloadItem, DownloadStatus};
use crate::paths::{
    AUDIO_PART, ENTRY_FILE, VIDEO_PART, is_mp4_file, safe_file_name, safe_id, validate_identity,
};
use crate::{DownloadError, DownloadResult};

const STORED_VERSION: u32 = 1;

#[derive(Debug, Serialize, Deserialize)]
struct StoredEntry {
    #[serde(default = "stored_version")]
    version: u32,
    item: DownloadItem,
    file_name: String,
}

fn stored_version() -> u32 {
    STORED_VERSION
}

pub(crate) fn unix_seconds() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or_default()
}

pub(crate) fn partial_size(path: &Path) -> u64 {
    std::fs::metadata(path)
        .map(|metadata| metadata.len())
        .unwrap_or(0)
}

pub(crate) fn partial_bytes(dir: &Path) -> u64 {
    partial_size(&dir.join(VIDEO_PART)).saturating_add(partial_size(&dir.join(AUDIO_PART)))
}

pub(crate) fn sort_items(items: &mut [DownloadItem]) {
    items.sort_by(|left, right| {
        let left_rank = if left.status.is_active() { 0 } else { 1 };
        let right_rank = if right.status.is_active() { 0 } else { 1 };
        left_rank
            .cmp(&right_rank)
            .then_with(|| right.created_at.cmp(&left.created_at))
    });
}

pub(crate) fn write_entry(root: &Path, item: &DownloadItem, file_name: &str) -> DownloadResult<()> {
    if !safe_file_name(file_name) || !is_mp4_file(Path::new(file_name)) {
        return Err(DownloadError::new(
            "download_metadata_error",
            "下载文件名无效",
        ));
    }
    let stored = StoredEntry {
        version: STORED_VERSION,
        item: item.clone(),
        file_name: file_name.to_string(),
    };
    let bytes = serde_json::to_vec_pretty(&stored)
        .map_err(|_| DownloadError::new("download_metadata_error", "序列化下载信息失败"))?;
    let dir = root.join(&item.id);
    std::fs::create_dir_all(&dir)
        .map_err(|_| DownloadError::new("download_directory_error", "创建下载目录失败"))?;
    rlive_fs::write_recoverable_file(&dir.join(ENTRY_FILE), &bytes, |bytes| {
        serde_json::from_slice::<StoredEntry>(bytes).is_ok()
    })
    .map_err(|_| DownloadError::new("download_metadata_error", "保存下载信息失败"))
}

fn read_entry(dir: &Path) -> Option<StoredEntry> {
    let bytes = std::fs::read(dir.join(ENTRY_FILE)).ok()?;
    let stored: StoredEntry = serde_json::from_slice(&bytes).ok()?;
    (stored.version <= STORED_VERSION).then_some(stored)
}

/// 读取根目录下的全部条目，并修正崩溃遗留的状态。
///
/// 只信任目录名与稳定标识；`file_path` 永远由根目录和 `file_name` 重新计算，
/// 不读取元数据里的任意路径。
pub(crate) fn load_items(root: &Path) -> Vec<DownloadItem> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let mut items = Vec::new();
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() || !file_type.is_dir() {
            continue;
        }
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if !safe_id(&name) {
            continue;
        }
        let dir = entry.path();
        let Some(mut stored) = read_entry(&dir) else {
            continue;
        };
        let item = &mut stored.item;
        if item.id != name
            || validate_identity(&item.kind, &item.content_id, &item.part_id).is_err()
            || !safe_file_name(&stored.file_name)
            || !is_mp4_file(Path::new(&stored.file_name))
        {
            continue;
        }
        let final_path = dir.join(&stored.file_name);
        item.file_path = rlive_fs::path_to_string(&final_path);
        item.duration = finite_non_negative(item.duration);
        item.watch_progress = finite_non_negative(item.watch_progress);
        item.watch_duration = finite_non_negative(item.watch_duration);

        let mut changed = false;
        match item.status {
            DownloadStatus::Downloading | DownloadStatus::Merging => {
                item.status = DownloadStatus::Paused;
                item.error = Some("应用退出时中断，可继续下载".to_string());
                changed = true;
            }
            DownloadStatus::Completed if !final_path.is_file() => {
                item.status = DownloadStatus::Failed;
                item.error = Some("下载文件已被移动或删除".to_string());
                changed = true;
            }
            _ => {}
        }
        if item.status != DownloadStatus::Completed {
            let downloaded = partial_bytes(&dir);
            if item.downloaded_bytes != downloaded {
                item.downloaded_bytes = downloaded;
                changed = true;
            }
        }
        if changed {
            let _ = write_entry(root, item, &stored.file_name);
        }
        items.push(item.clone());
    }
    sort_items(&mut items);
    items
}

pub(crate) fn finite_non_negative(value: f64) -> f64 {
    if value.is_finite() && value >= 0.0 {
        value
    } else {
        0.0
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::{load_items, partial_bytes, write_entry};
    use crate::model::{DownloadItem, DownloadStatus};
    use crate::paths::{VIDEO_PART, safe_video_file_name};

    fn item(root: &Path) -> DownloadItem {
        let mut item = DownloadItem {
            id: "ugc-BV1test-42".into(),
            kind: "ugc".into(),
            content_id: "BV1test".into(),
            part_id: "42".into(),
            title: "测试".into(),
            cover: String::new(),
            author: String::new(),
            duration: 0.0,
            quality: 80,
            quality_label: String::new(),
            cache_danmaku: false,
            status: DownloadStatus::Downloading,
            downloaded_bytes: 0,
            total_bytes: 0,
            created_at: 1,
            completed_at: None,
            file_path: String::new(),
            error: None,
            request_generation: 1,
            discard_partials: false,
            watch_progress: 0.0,
            watch_duration: 0.0,
        };
        item.file_path = rlive_fs::path_to_string(
            &root
                .join(&item.id)
                .join(safe_video_file_name(&item.title, &item.id)),
        );
        item
    }

    #[test]
    fn restart_turns_active_downloads_into_resumable_paused_items() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let mut item = item(root);
        let file_name = safe_video_file_name(&item.title, &item.id);
        let dir = root.join(&item.id);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(VIDEO_PART), b"partial").unwrap();
        write_entry(root, &item, &file_name).unwrap();

        item.status = DownloadStatus::Downloading;
        let loaded = load_items(root);
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].status, DownloadStatus::Paused);
        assert_eq!(loaded[0].downloaded_bytes, partial_bytes(&dir));
        assert!(loaded[0].file_path.ends_with(&file_name));
    }
}
