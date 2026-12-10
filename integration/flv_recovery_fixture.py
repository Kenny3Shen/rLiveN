#!/usr/bin/env python3
"""Deterministic local FLV source and HLS request recorder for Windows acceptance."""

from __future__ import annotations

import argparse
import http.client
import json
import os
import re
import socket
import sys
import threading
import time
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit


FLV_TAG_AUDIO = 8
FLV_TAG_VIDEO = 9
FLV_TAG_SCRIPT = 18
FLV_HEADER_BYTES = 9
FLV_PREVIOUS_TAG_BYTES = 4
FLV_TAG_HEADER_BYTES = 11
SEGMENT_PATTERN = re.compile(r"^/segment-(\d{9})\.ts$")
LOG_LOCK = threading.Lock()


@dataclass(frozen=True)
class FlvTag:
    kind: int
    timestamp_ms: int
    raw: bytes
    payload: bytes


@dataclass(frozen=True)
class FlvSource:
    name: str
    header: bytes
    prelude: tuple[FlvTag, ...]
    media: tuple[FlvTag, ...]
    audio_config: bytes
    video_config: bytes

    @property
    def duration_ms(self) -> int:
        if not self.media:
            return 0
        return max(tag.timestamp_ms for tag in self.media) + 34


def now_ms() -> int:
    return int(time.time() * 1000)


def write_json(path: Path, value: dict[str, object]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(
        json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
    os.replace(temporary, path)


def log_event(log_path: Path, event: str, **fields: object) -> None:
    row = {"event": event, "atMs": now_ms(), **fields}
    line = json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n"
    with LOG_LOCK:
        log_path.parent.mkdir(parents=True, exist_ok=True)
        with log_path.open("a", encoding="utf-8", buffering=1) as stream:
            stream.write(line)


def read_timestamp(raw: bytes) -> int:
    low = (raw[4] << 16) | (raw[5] << 8) | raw[6]
    return low | (raw[7] << 24)


def replace_timestamp(raw: bytes, timestamp_ms: int) -> bytes:
    value = timestamp_ms.to_bytes(4, "big")
    rewritten = bytearray(raw)
    rewritten[4:7] = value[1:]
    rewritten[7] = value[0]
    return bytes(rewritten)


def parse_flv(path: Path, name: str) -> FlvSource:
    data = path.read_bytes()
    if len(data) < FLV_HEADER_BYTES + FLV_PREVIOUS_TAG_BYTES:
        raise ValueError(f"{name} FLV 文件过短")
    if data[:3] != b"FLV":
        raise ValueError(f"{name} 缺少 FLV 文件头")
    data_offset = int.from_bytes(data[5:9], "big")
    if data_offset < FLV_HEADER_BYTES or data_offset + 4 > len(data):
        raise ValueError(f"{name} FLV 文件头偏移无效")
    header = data[: data_offset + FLV_PREVIOUS_TAG_BYTES]
    cursor = data_offset + FLV_PREVIOUS_TAG_BYTES
    tags: list[FlvTag] = []
    while cursor < len(data):
        if cursor + FLV_TAG_HEADER_BYTES > len(data):
            raise ValueError(f"{name} FLV tag 头被截断")
        data_size = int.from_bytes(data[cursor + 1 : cursor + 4], "big")
        total = FLV_TAG_HEADER_BYTES + data_size
        end = cursor + total + FLV_PREVIOUS_TAG_BYTES
        if end > len(data):
            raise ValueError(f"{name} FLV tag 被截断")
        previous_size = int.from_bytes(data[cursor + total : end], "big")
        if previous_size != total:
            raise ValueError(f"{name} FLV PreviousTagSize 不匹配")
        raw = data[cursor:end]
        payload = data[cursor + FLV_TAG_HEADER_BYTES : cursor + total]
        tags.append(
            FlvTag(
                kind=raw[0] & 0x1F,
                timestamp_ms=read_timestamp(raw),
                raw=raw,
                payload=payload,
            )
        )
        cursor = end

    audio_config = next(
        (
            tag.payload
            for tag in tags
            if tag.kind == FLV_TAG_AUDIO
            and len(tag.payload) >= 2
            and tag.payload[0] >> 4 == 10
            and tag.payload[1] == 0
        ),
        None,
    )
    video_config = next(
        (
            tag.payload
            for tag in tags
            if tag.kind == FLV_TAG_VIDEO
            and len(tag.payload) >= 2
            and tag.payload[0] & 0x0F in (7, 12)
            and tag.payload[1] == 0
        ),
        None,
    )
    if audio_config is None or video_config is None:
        raise ValueError(f"{name} 缺少 AAC/H.264 sequence header")

    prelude: list[FlvTag] = []
    media: list[FlvTag] = []
    for tag in tags:
        if tag.kind == FLV_TAG_SCRIPT:
            prelude.append(tag)
        elif tag.kind == FLV_TAG_AUDIO:
            if tag.payload is audio_config:
                prelude.append(tag)
            else:
                media.append(tag)
        elif tag.kind == FLV_TAG_VIDEO:
            if tag.payload is video_config:
                prelude.append(tag)
            else:
                media.append(tag)
    media.sort(key=lambda tag: tag.timestamp_ms)
    return FlvSource(
        name=name,
        header=header,
        prelude=tuple(prelude),
        media=tuple(media),
        audio_config=audio_config,
        video_config=video_config,
    )


def send_chunk(stream, payload: bytes) -> None:
    stream.write(f"{len(payload):X}\r\n".encode("ascii"))
    stream.write(payload)
    stream.write(b"\r\n")
    stream.flush()


class SourceState:
    def __init__(
        self,
        source_a: FlvSource,
        source_b: FlvSource,
        control_dir: Path,
        log_path: Path,
        cut_after_ms: int,
    ) -> None:
        self.source_a = source_a
        self.source_b = source_b
        self.control_dir = control_dir
        self.log_path = log_path
        self.cut_after_ms = cut_after_ms
        self.cut_file = control_dir / "cut.ready"
        self.request_count = 0
        self.request_lock = threading.Lock()

    def next_request(self) -> int:
        with self.request_lock:
            self.request_count += 1
            return self.request_count


class SourceHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "rlive-flv-source"

    @property
    def state(self) -> SourceState:
        return self.server.state  # type: ignore[attr-defined]

    def log_message(self, format: str, *args: object) -> None:
        return

    def do_GET(self) -> None:
        path = urlsplit(self.path).path
        source, cut_enabled = {
            "/a.flv": (self.state.source_a, True),
            "/b.flv": (self.state.source_b, False),
        }.get(path, (None, False))
        if source is None:
            self.send_error(404)
            return
        self.stream_source(self.state.next_request(), path, source, cut_enabled)

    def stream_source(
        self,
        request_id: int,
        path: str,
        source: FlvSource,
        cut_enabled: bool,
    ) -> None:
        started_at = now_ms()
        bytes_sent = 0
        last_timestamp = 0
        truncated = False
        outcome = "running"
        log_event(
            self.state.log_path,
            "source_start",
            requestId=request_id,
            source=path,
            firstMediaMs=source.media[0].timestamp_ms if source.media else 0,
        )
        self.send_response(200)
        self.send_header("Content-Type", "video/x-flv")
        self.send_header("Transfer-Encoding", "chunked")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Connection", "close")
        self.end_headers()
        try:
            send_chunk(self.wfile, source.header)
            bytes_sent += len(source.header)
            for tag in source.prelude:
                send_chunk(self.wfile, tag.raw)
                bytes_sent += len(tag.raw)

            if not source.media:
                raise ValueError("FLV 源没有音视频 tag")
            first_media_ms = source.media[0].timestamp_ms
            wall_base = time.monotonic()
            for tag in source.media:
                delay = (tag.timestamp_ms - first_media_ms) / 1000.0 - (
                    time.monotonic() - wall_base
                )
                if delay > 0:
                    time.sleep(delay)
                if (
                    cut_enabled
                    and tag.timestamp_ms >= self.state.cut_after_ms
                    and self.state.cut_file.is_file()
                ):
                    truncated = True
                    outcome = "truncated"
                    self.close_connection = True
                    break
                send_chunk(self.wfile, tag.raw)
                bytes_sent += len(tag.raw)
                last_timestamp = tag.timestamp_ms
            else:
                self.wfile.write(b"0\r\n\r\n")
                self.wfile.flush()
                outcome = "eof"
        except (BrokenPipeError, ConnectionResetError, OSError):
            outcome = "client_closed"
        finally:
            log_event(
                self.state.log_path,
                "source_end",
                requestId=request_id,
                source=path,
                truncated=truncated,
                outcome=outcome,
                bytesSent=bytes_sent,
                lastMediaMs=last_timestamp,
                durationMs=now_ms() - started_at,
            )
            if truncated:
                try:
                    self.connection.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass


class SourceServer(ThreadingHTTPServer):
    daemon_threads = True
    state: SourceState


class ProxyState:
    def __init__(self, target: str, log_path: Path) -> None:
        parsed = urlsplit(target)
        if parsed.scheme != "http" or not parsed.hostname:
            raise ValueError("HLS 目标必须是本机 HTTP 地址")
        self.host = parsed.hostname
        self.port = parsed.port or 80
        self.prefix = parsed.path.rsplit("/", 1)[0]
        self.log_path = log_path


class ProxyHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "rlive-hls-recorder"

    @property
    def state(self) -> ProxyState:
        return self.server.state  # type: ignore[attr-defined]

    def log_message(self, format: str, *args: object) -> None:
        return

    def do_HEAD(self) -> None:
        self.forward(head_only=True)

    def do_GET(self) -> None:
        self.forward(head_only=False)

    def forward(self, head_only: bool) -> None:
        path = urlsplit(self.path).path
        if path != "/index.m3u8" and not SEGMENT_PATTERN.fullmatch(path):
            self.send_text(404, "Not Found")
            return
        connection = http.client.HTTPConnection(
            self.state.host,
            self.state.port,
            timeout=15,
        )
        headers = {"Accept-Encoding": "identity"}
        if self.headers.get("Range"):
            headers["Range"] = self.headers["Range"]
        try:
            connection.request("HEAD" if head_only else "GET", self.state.prefix + path, headers=headers)
            response = connection.getresponse()
            body = response.read()
            kind = "manifest" if path == "/index.m3u8" else "segment"
            fields: dict[str, object] = {
                "kind": kind,
                "path": path,
                "status": response.status,
                "bytes": len(body),
            }
            if kind == "segment":
                match = SEGMENT_PATTERN.fullmatch(path)
                fields["segmentIndex"] = int(match.group(1)) if match else -1
            if kind == "manifest" and response.status == 200:
                text = body.decode("utf-8", "replace")
                sequence_match = re.search(
                    r"(?m)^#EXT-X-MEDIA-SEQUENCE:(\d+)\s*$", text
                )
                segments = [
                    line.strip()
                    for line in text.splitlines()
                    if line.strip() and not line.lstrip().startswith("#")
                ]
                indexes = [
                    int(match.group(1))
                    for segment in segments
                    if (match := SEGMENT_PATTERN.fullmatch("/" + segment))
                ]
                fields.update(
                    {
                        "sequence": int(sequence_match.group(1))
                        if sequence_match
                        else 0,
                        "segmentCount": len(segments),
                        "endlist": "#EXT-X-ENDLIST" in text,
                        "firstSegment": indexes[0] if indexes else None,
                        "lastSegment": indexes[-1] if indexes else None,
                    }
                )
            log_event(self.state.log_path, "hls_request", **fields)
            self.send_response(response.status)
            self.send_header(
                "Content-Type",
                response.getheader("Content-Type")
                or (
                    "application/vnd.apple.mpegurl"
                    if kind == "manifest"
                    else "video/mp2t"
                ),
            )
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Connection", "close")
            if response.getheader("Content-Range"):
                self.send_header("Content-Range", response.getheader("Content-Range"))
            self.end_headers()
            if not head_only:
                self.wfile.write(body)
            self.close_connection = True
        except (OSError, http.client.HTTPException):
            log_event(
                self.state.log_path,
                "hls_request",
                kind="error",
                path=path,
                status=502,
                bytes=0,
            )
            self.send_text(502, "Bad Gateway")
        finally:
            connection.close()

    def send_text(self, status: int, message: str) -> None:
        body = message.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)
        self.close_connection = True


class ProxyServer(ThreadingHTTPServer):
    daemon_threads = True
    state: ProxyState


def run_source(args: argparse.Namespace) -> None:
    source_a = parse_flv(Path(args.source_a), "a")
    source_b = parse_flv(Path(args.source_b), "b")
    if source_a.audio_config != source_b.audio_config:
        raise ValueError("两路 FLV 的 AAC 编解码配置不一致")
    if source_a.video_config != source_b.video_config:
        raise ValueError("两路 FLV 的 H.264 编解码配置不一致")
    control_dir = Path(args.control_dir)
    control_dir.mkdir(parents=True, exist_ok=True)
    server = SourceServer(("127.0.0.1", 0), SourceHandler)
    server.state = SourceState(
        source_a,
        source_b,
        control_dir,
        Path(args.log),
        args.cut_after_ms,
    )
    write_json(
        Path(args.ready),
        {
            "port": server.server_port,
            "sourceADurationMs": source_a.duration_ms,
            "sourceBDurationMs": source_b.duration_ms,
            "configMatch": True,
            "cutAfterMs": args.cut_after_ms,
        },
    )
    log_event(Path(args.log), "source_ready", port=server.server_port)
    server.serve_forever()


def run_proxy(args: argparse.Namespace) -> None:
    server = ProxyServer(("127.0.0.1", 0), ProxyHandler)
    server.state = ProxyState(args.target, Path(args.log))
    write_json(Path(args.ready), {"port": server.server_port})
    log_event(Path(args.log), "hls_proxy_ready", port=server.server_port)
    server.serve_forever()


def main() -> int:
    parser = argparse.ArgumentParser()
    subparsers = parser.add_subparsers(dest="mode", required=True)

    source = subparsers.add_parser("source")
    source.add_argument("--source-a", required=True)
    source.add_argument("--source-b", required=True)
    source.add_argument("--control-dir", required=True)
    source.add_argument("--log", required=True)
    source.add_argument("--ready", required=True)
    source.add_argument("--cut-after-ms", type=int, default=16_000)
    source.set_defaults(handler=run_source)

    proxy = subparsers.add_parser("hls-proxy")
    proxy.add_argument("--target", required=True)
    proxy.add_argument("--log", required=True)
    proxy.add_argument("--ready", required=True)
    proxy.set_defaults(handler=run_proxy)

    args = parser.parse_args()
    try:
        args.handler(args)
    except KeyboardInterrupt:
        return 0
    except Exception as error:
        print(f"FLV 验收夹具失败：{error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
