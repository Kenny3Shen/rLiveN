/**
 * 在隔离数据目录下运行 IPTV NSH 测试。
 *
 * 用法：bun run test:iptv [--nsh <path>] [nsh test 参数...]
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const rawArgs = process.argv.slice(2);
const args = rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs;

let nsh = "nsh";
const forwarded: string[] = [];
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === "--nsh") {
    const value = args[index + 1];
    if (!value) {
      console.error("--nsh requires a path");
      process.exit(1);
    }
    nsh = value;
    index += 1;
  } else if (arg.startsWith("--nsh=")) {
    nsh = arg.slice("--nsh=".length);
  } else {
    forwarded.push(arg);
  }
}

const temporaryRoot = mkdtempSync(join(tmpdir(), "rlive-nsh-iptv-"));
const environment: NodeJS.ProcessEnv = {
  ...process.env,
  RLIVE_DB_PATH: join(temporaryRoot, "rlive.db"),
  RLIVE_DATA_DIR: temporaryRoot,
};

try {
  const result = spawnSync(nsh, ["test", "src/iptv/IptvPage.test.tsx", ...forwarded], {
    cwd: repoRoot,
    env: environment,
    stdio: "inherit",
  });

  if (result.error) {
    console.error(result.error.message);
    process.exitCode = 1;
  } else if (result.signal) {
    process.kill(process.pid, result.signal);
  } else {
    process.exitCode = result.status ?? 1;
  }
} finally {
  rmSync(temporaryRoot, { recursive: true, force: true });
}
