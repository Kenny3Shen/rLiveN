import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const config = join(root, ".cargo", "config.toml");
const relative = ".cargo/rlive-nsh-0.10.0";
const local = join(root, relative);
const override = `paths = ["${relative}"]\n`;
const installed = existsSync(config);
if (installed && readFileSync(config, "utf8") !== override) {
  throw new Error("已有项目 Cargo 配置，保留原文件，未启用本地覆盖。");
}

if (process.argv[2] === "--remove") {
  if (installed) {
    rmSync(config);
    rmSync(local, { recursive: true, force: true });
  }
  console.log("已撤销本地 NSH 调试覆盖。");
} else {
  const cargo = process.env.CARGO_HOME || join(homedir(), ".cargo");
  const source = join(cargo, "registry", "src", "index.crates.io-1949cf8c6b5b557f", "nsh-core-0.10.0");
  const file = "src/reactive.rs";
  if (!existsSync(join(source, file))) throw new Error("缺少 nsh-core 0.10.0，请先运行 nsh check。");
  const original = readFileSync(join(source, file), "utf8");
  const marker = "    let in_effect = graph";
  if (original.split(marker).length !== 2) throw new Error("nsh-core 诊断实现不匹配。");
  const patched = original.replace(marker, `    if node.kind != Kind::Signal {
        return;
    }
${marker}`);
  if (!existsSync(local)) {
    mkdirSync(join(root, ".cargo"), { recursive: true });
    cpSync(source, local, { recursive: true });
    writeFileSync(join(local, file), patched);
  } else if (readFileSync(join(local, file), "utf8") !== patched) {
    throw new Error("本地副本与 NSH #6408 不匹配，未覆盖。");
  }
  if (!installed) writeFileSync(config, override, { flag: "wx" });
  console.log("已启用 NSH 0.10.0 调试修复 #6408，保留真实信号写入诊断。");
}
