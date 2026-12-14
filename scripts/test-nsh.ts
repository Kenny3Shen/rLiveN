import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

let nsh = "nsh";
const forwarded: string[] = [];
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === "--nsh" || arg.startsWith("--nsh=")) {
    const value = arg === "--nsh" ? args[++index] : arg.slice("--nsh=".length);
    if (!value || value.startsWith("-")) {
      console.error("--nsh 需要指定可执行文件路径");
      process.exit(1);
    }
    nsh = value;
  } else if (arg !== "--") {
    forwarded.push(arg);
  }
}

const file = forwarded.length && !forwarded[0].startsWith("-") ? forwarded.shift()! : "App.test.tsx";
if (!/\.test\.tsx?$/.test(file)) {
  console.error("请在选项前指定一个 .test.ts 或 .test.tsx 文件，不传文件时运行 App.test.tsx");
  process.exit(1);
}
if (forwarded.some((arg) => arg === "--attach" || arg.startsWith("--attach="))) {
  console.error("已有会话不会继承隔离数据目录，不能使用 --attach");
  process.exit(1);
}

const temporaryRoot = mkdtempSync(join(tmpdir(), "rlive-nsh-"));
const environment: NodeJS.ProcessEnv = {
  ...process.env,
  RLIVE_DB_PATH: join(temporaryRoot, "rlive.db"),
  RLIVE_DATA_DIR: temporaryRoot,
};

try {
  const result = spawnSync(nsh, ["test", file, ...forwarded], {
    cwd: repoRoot,
    env: environment,
    stdio: "inherit",
  });

  if (result.error) {
    console.error(result.error.message);
    process.exitCode = 1;
  } else if (result.signal) {
    console.error(`nsh 被信号 ${result.signal} 中断`);
    process.exitCode = 1;
  } else {
    process.exitCode = result.status ?? 1;
  }
} finally {
  rmSync(temporaryRoot, { recursive: true, force: true });
}
