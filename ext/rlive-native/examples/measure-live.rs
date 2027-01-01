use std::env;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};
use std::time::Duration;

use rlive_native::Live;
use tracing_subscriber::filter::Targets;
use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::util::SubscriberInitExt;

fn main() -> ExitCode {
    match measure() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

fn measure() -> Result<(), String> {
    let args: Vec<_> = env::args().skip(1).collect();
    let [site, room, seconds, nsh, out_dir] = args.as_slice() else {
        return Err("参数：平台 房间号 观测秒数 nsh.exe绝对路径 报告目录".into());
    };
    if !Path::new(nsh).is_absolute()
        || !Path::new(nsh).is_file()
        || !Path::new(out_dir).is_absolute()
    {
        return Err("请指定可用的 NSH 和报告目录的绝对路径".into());
    }
    let duration = seconds.parse::<u32>().map_err(|_| "观测时长必须是秒数")?;
    let startup_only = (2..=4).contains(&duration);
    if !startup_only && duration < 601 {
        return Err("起播观测为 2 到 4 秒，长测至少需要 601 秒".into());
    }
    if !env::var_os("RLIVE_DB_PATH")
        .map(PathBuf::from)
        .is_some_and(|path| path.is_absolute() && path.try_exists().ok() == Some(false))
    {
        return Err("请将 RLIVE_DB_PATH 设为不存在的绝对路径，以隔离用户数据库".into());
    }
    tracing_subscriber::registry()
        .with(
            Targets::new().with_target("rlive_flv", tracing_subscriber::filter::LevelFilter::INFO),
        )
        .with(
            tracing_subscriber::fmt::layer()
                .with_target(false)
                .with_writer(std::io::stderr),
        )
        .init();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| "无法启动观测")?;
    let session = runtime.block_on(Live::open_room(
        site.clone(),
        room.clone(),
        None,
        None,
        None,
        None,
        None,
    ))?;
    let url = session.playback_url.ok_or("房间未开播或没有可用流")?;
    let script = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../integration/media-probe/Measure-Live.ps1");
    let mut command = Command::new("pwsh");
    command.arg("-NoProfile").arg("-File").arg(script).args([
        "-HlsUrl", &url, "-Seconds", seconds, "-Nsh", nsh, "-OutDir", out_dir,
    ]);
    if startup_only {
        command.arg("-AllowShort");
    }
    let result = command.status();
    Live::close_room(url.clone());
    let address = reqwest::Url::parse(&url)
        .ok()
        .and_then(|url| url.port())
        .ok_or("无本机播放端口")?;
    for _ in 0..50 {
        if std::net::TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, address)).is_err() {
            return match result {
                Ok(status) if status.success() => Ok(()),
                _ => Err("原生播放长测未通过，请查看本次报告".into()),
            };
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Err("观测结束后本机监听未释放".into())
}
