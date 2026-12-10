use std::env;
use std::path::PathBuf;
use std::process::ExitCode;
use std::time::{Duration, Instant};

use rlive_native::LiveChat;

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    match measure().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

async fn measure() -> Result<(), String> {
    let args: Vec<_> = env::args().skip(1).collect();
    let [site, room, seconds] = args.as_slice() else {
        return Err("参数：平台 公开弹幕标识 观测秒数（1–30）".into());
    };
    let seconds = seconds
        .parse::<u64>()
        .ok()
        .filter(|value| (1..=30).contains(value))
        .ok_or("观测时长须为 1 至 30 秒")?;
    if !env::var_os("RLIVE_DB_PATH")
        .map(PathBuf::from)
        .is_some_and(|path| path.is_absolute() && path.try_exists().ok() == Some(false))
    {
        return Err("请将 RLIVE_DB_PATH 设为不存在的绝对路径，以隔离用户数据库".into());
    }

    let started = Instant::now();
    let session = LiveChat::start(site.clone(), room.clone(), None).await?;
    let mut last_state = String::new();
    let received = loop {
        let batch = LiveChat::poll(session.clone(), 0);
        if batch.state != last_state {
            println!("{}ms {}", started.elapsed().as_millis(), batch.state);
            last_state = batch.state;
        }
        if !batch.messages.is_empty() {
            println!(
                "{}ms messages={}",
                started.elapsed().as_millis(),
                batch.messages.len()
            );
            break true;
        }
        if last_state == "closed" || started.elapsed() >= Duration::from_secs(seconds) {
            break false;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    };

    LiveChat::stop(session.clone());
    let stopped = LiveChat::poll(session, 0);
    if stopped.state != "closed" || !stopped.messages.is_empty() {
        return Err("停止后仍能读取弹幕会话".into());
    }
    println!("stopped=closed");
    if !received {
        return Err("观测期间未收到公开文字消息".into());
    }
    Ok(())
}
