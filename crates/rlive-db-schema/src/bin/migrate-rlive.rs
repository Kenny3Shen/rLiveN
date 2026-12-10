use std::path::PathBuf;
use std::process::ExitCode;

fn main() -> ExitCode {
    let args: Vec<_> = std::env::args_os().skip(1).map(PathBuf::from).collect();
    let [source, target] = args.as_slice() else {
        eprintln!("用法：migrate-rlive <旧版 rlive.db> <尚不存在的 rLiveN rlive.db>");
        return ExitCode::from(2);
    };
    match rlive_db_schema::migrate_rlive_database(source, target) {
        Ok(rows) => {
            println!("已迁移 {rows} 条数据库记录至 {}", target.display());
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("数据库迁移失败：{error}");
            ExitCode::FAILURE
        }
    }
}
