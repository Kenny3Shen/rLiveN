"""同步采样 Windows 默认播放端点上发布进程的音频峰值；不录音或改动音量。"""

import argparse
import json
import math
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

from pycaw.pycaw import AudioUtilities, IAudioMeterInformation


def session_peak(pid):
    peaks = []
    for session in AudioUtilities.GetAllSessions():
        if session.ProcessId == pid and session.State == 1:
            meter = session._ctl.QueryInterface(IAudioMeterInformation)
            peak = float(meter.GetPeakValue())
            if 0 <= peak <= 1:
                peaks.append(peak)
    return max(peaks, default=None)


def observe(evidence, deadline):
    samples_path = evidence / "samples.jsonl"
    finished = evidence / "summary.json"
    if finished.exists():
        raise ValueError("观测已结束，不能回溯采样")
    target_pid = None
    peaks = []
    offset = 0
    last_seq = 0
    reason = None
    while time.monotonic() < deadline and not finished.exists():
        if samples_path.is_file():
            with samples_path.open("rb") as stream:
                stream.seek(offset)
                data = stream.read()
            end = data.rfind(b"\n") + 1
            if end:
                offset += end
                batch = [json.loads(line) for line in data[:end].splitlines()]
                if target_pid is None:
                    target_pid = batch[0]["process_id"]
                if any(row["process_id"] != target_pid for row in batch):
                    reason = "process_changed"
                    break
                row = batch[-1]
                stamp = datetime.fromisoformat(row["utc"])
                age = (datetime.now(timezone.utc) - stamp).total_seconds()
                if row["state"] == "playing" and row["seq"] > last_seq and 0 <= age <= 1.5:
                    last_seq = row["seq"]
                    peak = session_peak(target_pid)
                    if peak is not None:
                        peaks.append(peak)
        time.sleep(0.2)

    nonzero = sum(value > 0 for value in peaks)
    if reason is None and nonzero < 2:
        reason = "insufficient_nonzero"
    return {
        "status": "failed" if reason else "passed",
        "reason": reason,
        "pid": target_pid,
        "valid_samples": len(peaks),
        "zero_samples": len(peaks) - nonzero,
        "nonzero_samples": nonzero,
        "max_peak": max(peaks, default=None),
        "default_endpoint_only": True,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence_dir", type=Path, help="与 Test-LiveRelease 共用的新证据目录")
    parser.add_argument("--timeout", type=float, default=90, help="从启动起最多等待的秒数")
    args = parser.parse_args()
    if not math.isfinite(args.timeout) or args.timeout <= 0:
        parser.error("--timeout 必须是有限正数")
    deadline = time.monotonic() + args.timeout
    while not args.evidence_dir.is_dir():
        if time.monotonic() >= deadline:
            parser.exit(2, "证据目录未出现\n")
        time.sleep(0.2)
    path = args.evidence_dir / "audio-summary.json"
    if path.exists():
        parser.exit(2, "音频摘要已存在，拒绝覆盖\n")
    summary = observe(args.evidence_dir, deadline)
    with path.open("x", encoding="utf-8") as output:
        json.dump(summary, output, indent=2)
        output.write("\n")
    print(path)
    return 0 if summary["status"] == "passed" else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError) as error:
        sys.exit(f"音频采样失败：{error}")
