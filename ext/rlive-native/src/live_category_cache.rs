use std::fs;
use std::io::{BufReader, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use rlive_live::models::live::{LiveCategory, SiteId};
use tokio::task::spawn_blocking;

const FRESH_FOR: Duration = Duration::from_secs(24 * 60 * 60);
const MAX_AGE: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const MAX_BYTES: u64 = 2 * 1024 * 1024;

fn usable(categories: &[LiveCategory]) -> bool {
    categories.iter().any(|parent| !parent.children.is_empty())
}

fn read(path: &Path) -> Option<(Duration, Vec<LiveCategory>)> {
    let file = fs::File::open(path).ok()?;
    let metadata = file.metadata().ok()?;
    let age = metadata.modified().ok()?.elapsed().ok()?;
    if age >= MAX_AGE || metadata.len() > MAX_BYTES {
        return None;
    }
    let categories: Vec<LiveCategory> = serde_json::from_reader(BufReader::new(file)).ok()?;
    usable(&categories).then_some((age, categories))
}

fn save(directory: &Path, path: &Path, data: &[u8]) -> std::io::Result<()> {
    fs::create_dir_all(directory)?;
    let mut temporary = tempfile::NamedTempFile::new_in(directory)?;
    temporary.write_all(data)?;
    temporary.persist(path)?;
    Ok(())
}

pub(crate) async fn load_or_fetch(
    directory: Option<PathBuf>,
    site: &SiteId,
    fetch: impl Future<Output = Result<Vec<LiveCategory>, String>>,
) -> Result<Vec<LiveCategory>, String> {
    let Some(directory) = directory.filter(|_| !matches!(site, SiteId::Youtube | SiteId::Douyin))
    else {
        return fetch.await;
    };
    let path = directory.join(format!("live-categories-{}.json", site.as_str()));
    let source = path.clone();
    let cached = spawn_blocking(move || read(&source)).await.ok().flatten();
    let stale = match cached {
        Some((age, categories)) if age < FRESH_FOR => return Ok(categories),
        Some((_, categories)) => Some(categories),
        None => None,
    };
    let categories = match fetch.await {
        Ok(categories) if usable(&categories) => categories,
        Ok(_) => return stale.ok_or_else(|| "平台未返回可用直播分类".to_owned()),
        Err(error) => return stale.ok_or(error),
    };
    if let Ok(data) = serde_json::to_vec(&categories)
        && data.len() as u64 <= MAX_BYTES
    {
        let _ = spawn_blocking(move || save(&directory, &path, &data)).await;
    }
    Ok(categories)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rlive_live::models::live::LiveSubCategory;
    use std::time::SystemTime;

    fn tree(name: &str) -> Vec<LiveCategory> {
        vec![LiveCategory {
            id: "game".into(),
            name: name.into(),
            children: vec![LiveSubCategory {
                id: "1".into(),
                name: "策略".into(),
                parent_id: "game".into(),
                pic: None,
            }],
        }]
    }

    #[tokio::test]
    async fn reuses_only_the_requested_site_and_refreshes_after_expiry() {
        let root = tempfile::tempdir().unwrap();
        let directory = || Some(root.path().join("cache"));
        let site = SiteId::Bilibili;
        load_or_fetch(directory(), &site, async { Ok(tree("游戏")) })
            .await
            .unwrap();
        let hit = load_or_fetch(directory(), &site, async {
            panic!("命中时不应联网")
        })
        .await
        .unwrap();
        assert_eq!(hit[0].children[0].name, "策略");
        let other = load_or_fetch(directory(), &SiteId::Douyu, async { Ok(tree("娱乐")) })
            .await
            .unwrap();
        assert_eq!(other[0].name, "娱乐");

        let path = root.path().join("cache/live-categories-bilibili.json");
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(SystemTime::now() - FRESH_FOR)
            .unwrap();
        for (response, expected) in [
            (Err("断网".into()), "游戏"),
            (Ok(vec![]), "游戏"),
            (Ok(tree("新目录")), "新目录"),
        ] {
            let result = load_or_fetch(directory(), &site, async { response })
                .await
                .unwrap();
            assert_eq!(result[0].name, expected);
        }
        assert_eq!(read(&path).unwrap().1[0].name, "新目录");
    }

    #[tokio::test]
    async fn ignores_invalid_or_too_old_cache_and_tolerates_write_failure() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("live-categories-huya.json");
        let directory = || Some(root.path().to_owned());
        for data in [b"{".as_slice(), b"[]"] {
            fs::write(&path, data).unwrap();
            assert!(read(&path).is_none());
        }
        fs::write(&path, serde_json::to_vec(&tree("游戏")).unwrap()).unwrap();
        for time in [SystemTime::now() - MAX_AGE, SystemTime::now() + FRESH_FOR] {
            fs::File::options()
                .write(true)
                .open(&path)
                .unwrap()
                .set_modified(time)
                .unwrap();
            let error = load_or_fetch(directory(), &SiteId::Huya, async { Err("断网".into()) })
                .await
                .unwrap_err();
            assert_eq!(error, "断网");
        }
        let result = load_or_fetch(Some(path), &SiteId::Huya, async { Ok(tree("娱乐")) })
            .await
            .unwrap();
        assert_eq!(result[0].name, "娱乐");
    }
}
