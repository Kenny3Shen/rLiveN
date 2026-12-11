use rlive_danmaku::proto::{ProtoReader, ProtoValue};

use crate::VideoResult;
use crate::model::{VideoDanmakuItem, media_error};

const MAX_CONTENT: usize = 512;

pub(crate) fn decode(bytes: &[u8]) -> VideoResult<Vec<VideoDanmakuItem>> {
    let mut reader = ProtoReader::new(bytes);
    let mut items = Vec::new();
    while let Some((field, value)) = reader
        .next_field()
        .map_err(|error| media_error("bilibili_danmaku_proto", error))?
    {
        if let (1, ProtoValue::Bytes(elem)) = (field, value)
            && let Some(item) = decode_elem(elem)?
        {
            items.push(item);
        }
    }
    Ok(items)
}

fn decode_elem(bytes: &[u8]) -> VideoResult<Option<VideoDanmakuItem>> {
    let mut reader = ProtoReader::new(bytes);
    let mut id = String::new();
    let mut progress = 0_i64;
    let mut mode = 0_i32;
    let mut font_size = 0_i32;
    let mut color = 0_u32;
    let mut content = String::new();
    let mut weight = 0_i32;
    let mut pool = 0_i32;
    while let Some((field, value)) = reader
        .next_field()
        .map_err(|error| media_error("bilibili_danmaku_elem", error))?
    {
        match (field, value) {
            (1, ProtoValue::Varint(raw)) => id = raw.to_string(),
            (2, ProtoValue::Varint(raw)) => progress = raw as i64,
            (3, ProtoValue::Varint(raw)) => mode = raw as i32,
            (4, ProtoValue::Varint(raw)) => font_size = raw as i32,
            (5, ProtoValue::Varint(raw)) => color = u32::try_from(raw).unwrap_or(0xff_ffff),
            (7, ProtoValue::Bytes(raw)) => {
                content = String::from_utf8_lossy(raw)
                    .chars()
                    .take(MAX_CONTENT)
                    .collect();
            }
            (9, ProtoValue::Varint(raw)) => weight = raw as i32,
            (11, ProtoValue::Varint(raw)) => pool = raw as i32,
            _ => {}
        }
    }
    let content = content.trim().to_string();
    if content.is_empty() {
        return Ok(None);
    }
    if id.is_empty() {
        id = format!("{progress}-{content}");
    }
    Ok(Some(VideoDanmakuItem {
        id,
        progress_ms: progress,
        mode: if mode == 0 { 1 } else { mode },
        font_size: if font_size == 0 { 25 } else { font_size },
        color: if color == 0 { 0xff_ffff } else { color },
        content,
        weight,
        pool,
    }))
}
