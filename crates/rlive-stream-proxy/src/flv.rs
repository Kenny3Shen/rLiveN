//! 有状态的 FLV tag 拼接。
//!
//! 默认续接沿用斗鱼 HTTP-FLV 的现有行为；需要把时间轴重置的新连接接回旧流时，
//! 使用独立的 rebase 模式等待视频关键帧，并以同一偏移平移音视频 DTS。

const MAX_TAG_BYTES: usize = 8 * 1024 * 1024;
const FLV_HEADER_BYTES: usize = 9;
const FLV_PREVIOUS_TAG_BYTES: usize = 4;
const FLV_TAG_HEADER_BYTES: usize = 11;
const FLV_TAG_AUDIO: u8 = 8;
const FLV_TAG_VIDEO: u8 = 9;
const FLV_TAG_SCRIPT: u8 = 18;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum RebaseState {
    #[default]
    Idle,
    WaitingForKeyframe,
    Active {
        offset: i64,
    },
}

/// 跨连接保留编解码配置与时间轴状态的 FLV tag 拼接器。
#[derive(Debug, Default)]
pub struct FlvSplicer {
    pending: Vec<u8>,
    header_seen: bool,
    metadata_seen: bool,
    /// 首次看到的编解码配置；同时充当「已经见过配置」的标记。
    audio_config: Option<Vec<u8>>,
    video_config: Option<Vec<u8>>,
    last_audio_dts: Option<i64>,
    #[cfg(feature = "flv-remux")]
    first_video_dts: Option<i64>,
    last_video_dts: Option<i64>,
    rebase: RebaseState,
}

impl FlvSplicer {
    pub fn new() -> Self {
        Self::default()
    }

    /// 开始一条普通续接连接。
    ///
    /// 丢弃上一连接可能留下的半 tag，但保留跨连接必须一致的编解码配置与
    /// 时间戳状态。
    pub fn begin_connection(&mut self) {
        self.pending.clear();
        self.header_seen = false;
        self.rebase = RebaseState::Idle;
    }

    /// 开始一条时间戳可能重置、需要接回旧时间轴的连接。
    ///
    /// 与普通续接一样丢弃旧半 tag 并复用编解码配置；在收到新连接的首个视频
    /// 关键帧之前不输出音视频。首个关键帧确定统一偏移后，音视频 DTS 用同一
    /// 偏移平移，从而保持各自轨道单调并接续前一流。
    pub fn begin_rebased_connection(&mut self) {
        self.pending.clear();
        self.header_seen = false;
        self.rebase = RebaseState::WaitingForKeyframe;
    }

    #[cfg(feature = "flv-remux")]
    pub(crate) fn video_dts(&self) -> Option<(i64, i64)> {
        self.first_video_dts.zip(self.last_video_dts)
    }

    /// 推入新连接字节，返回当前可安全写往下游的完整 tag。
    pub fn push(&mut self, bytes: &[u8], first_connection: bool) -> Result<Vec<u8>, String> {
        self.pending.extend_from_slice(bytes);
        let mut consumed = 0;
        let mut output = Vec::new();
        if !self.header_seen {
            if self.pending.len() < FLV_HEADER_BYTES + FLV_PREVIOUS_TAG_BYTES {
                return Ok(Vec::new());
            }
            if &self.pending[..3] != b"FLV" {
                return Err("斗鱼 FLV 响应缺少文件头".into());
            }
            let data_offset = u32::from_be_bytes([
                self.pending[5],
                self.pending[6],
                self.pending[7],
                self.pending[8],
            ]) as usize;
            if !(FLV_HEADER_BYTES..=1_024).contains(&data_offset) {
                return Err("斗鱼 FLV 文件头偏移无效".into());
            }
            if self.pending.len() < data_offset + FLV_PREVIOUS_TAG_BYTES {
                return Ok(Vec::new());
            }
            consumed = data_offset + FLV_PREVIOUS_TAG_BYTES;
            self.header_seen = true;
            if first_connection {
                output.reserve(bytes.len());
                output.extend_from_slice(&self.pending[..consumed]);
            }
        }
        consumed = self.push_tags(first_connection, consumed, &mut output)?;
        if consumed > 0 {
            // 只压缩一次，未完成 tag 的尾部由 drain 搬移一次，而不是每个 tag 都搬移。
            self.pending.drain(..consumed);
        }
        Ok(output)
    }

    fn push_tags(
        &mut self,
        first_connection: bool,
        mut cursor: usize,
        output: &mut Vec<u8>,
    ) -> Result<usize, String> {
        let mut rebase = self.rebase;
        loop {
            if self.pending.len().saturating_sub(cursor) < FLV_TAG_HEADER_BYTES {
                break;
            }
            let data_size = ((self.pending[cursor + 1] as usize) << 16)
                | ((self.pending[cursor + 2] as usize) << 8)
                | self.pending[cursor + 3] as usize;
            if data_size > MAX_TAG_BYTES {
                return Err("斗鱼 FLV tag 超出长度上限".into());
            }
            let total = FLV_TAG_HEADER_BYTES + data_size;
            let tag_end = cursor + total + FLV_PREVIOUS_TAG_BYTES;
            if self.pending.len() < tag_end {
                break;
            }
            let previous_size = u32::from_be_bytes([
                self.pending[cursor + total],
                self.pending[cursor + total + 1],
                self.pending[cursor + total + 2],
                self.pending[cursor + total + 3],
            ]) as usize;
            if previous_size != total {
                return Err("斗鱼 FLV PreviousTagSize 不匹配".into());
            }
            let tag = &self.pending[cursor..tag_end];
            let tag_type = tag[0] & 0x1f;
            let timestamp = read_timestamp(tag);
            let data = &tag[FLV_TAG_HEADER_BYTES..total];
            if tag_type == FLV_TAG_SCRIPT {
                if first_connection && !self.metadata_seen {
                    self.metadata_seen = true;
                    extend_tag(output, tag, self.pending.len(), None);
                }
                cursor = tag_end;
                continue;
            }
            if tag_type == FLV_TAG_AUDIO {
                if is_audio_sequence_header(data) {
                    if self.audio_config.is_none() {
                        self.audio_config = Some(data.to_vec());
                        if first_connection {
                            extend_tag(output, tag, self.pending.len(), None);
                        }
                    } else if self.audio_config.as_deref() != Some(data) {
                        return Err("斗鱼 FLV 续接的音频配置发生变化".into());
                    }
                    cursor = tag_end;
                    continue;
                }
                let Some(timestamp) = shifted_media_timestamp(rebase, timestamp)? else {
                    cursor = tag_end;
                    continue;
                };
                if self.last_audio_dts.is_some_and(|last| timestamp <= last) {
                    if !first_connection
                        && self
                            .last_audio_dts
                            .is_some_and(|last| last - timestamp > 10_000)
                    {
                        return Err("斗鱼 FLV 续接的音频时间轴回退".into());
                    }
                    cursor = tag_end;
                    continue;
                }
                self.last_audio_dts = Some(timestamp);
                extend_shifted_tag(output, tag, self.pending.len(), rebase, timestamp);
                cursor = tag_end;
                continue;
            }
            if tag_type == FLV_TAG_VIDEO {
                if is_video_sequence_header(data) {
                    if self.video_config.is_none() {
                        self.video_config = Some(data.to_vec());
                        if first_connection {
                            extend_tag(output, tag, self.pending.len(), None);
                        }
                    } else if self.video_config.as_deref() != Some(data) {
                        return Err("斗鱼 FLV 续接的视频配置发生变化".into());
                    }
                    cursor = tag_end;
                    continue;
                }
                let timestamp = if rebase == RebaseState::WaitingForKeyframe {
                    if !is_video_keyframe(data) {
                        cursor = tag_end;
                        continue;
                    }
                    let offset = self
                        .last_video_dts
                        .or(self.last_audio_dts)
                        .map_or(0, |last| last.saturating_add(1) - timestamp);
                    let shifted = shift_timestamp(timestamp, offset)?;
                    self.rebase = RebaseState::Active { offset };
                    rebase = self.rebase;
                    shifted
                } else {
                    let Some(timestamp) = shifted_media_timestamp(rebase, timestamp)? else {
                        cursor = tag_end;
                        continue;
                    };
                    timestamp
                };
                if self.last_video_dts.is_some_and(|last| timestamp <= last) {
                    if !first_connection
                        && self
                            .last_video_dts
                            .is_some_and(|last| last - timestamp > 10_000)
                    {
                        return Err("斗鱼 FLV 续接的视频时间轴回退".into());
                    }
                    cursor = tag_end;
                    continue;
                }
                #[cfg(feature = "flv-remux")]
                self.first_video_dts.get_or_insert(timestamp);
                self.last_video_dts = Some(timestamp);
                extend_shifted_tag(output, tag, self.pending.len(), rebase, timestamp);
                cursor = tag_end;
                continue;
            }
            cursor = tag_end;
        }
        Ok(cursor)
    }
}

fn read_timestamp(tag: &[u8]) -> i64 {
    let timestamp_lo = ((tag[4] as i64) << 16) | ((tag[5] as i64) << 8) | tag[6] as i64;
    timestamp_lo | ((tag[7] as i64) << 24)
}

fn shifted_media_timestamp(rebase: RebaseState, timestamp: i64) -> Result<Option<i64>, String> {
    match rebase {
        RebaseState::Idle => Ok(Some(timestamp)),
        RebaseState::WaitingForKeyframe => Ok(None),
        RebaseState::Active { offset } => shift_timestamp(timestamp, offset).map(Some),
    }
}

fn shift_timestamp(timestamp: i64, offset: i64) -> Result<i64, String> {
    let shifted = timestamp
        .checked_add(offset)
        .ok_or_else(|| "斗鱼 FLV 续接的时间戳溢出".to_string())?;
    if !(0..=u32::MAX as i64).contains(&shifted) {
        return Err("斗鱼 FLV 续接的时间戳溢出".into());
    }
    Ok(shifted)
}

fn write_timestamp(tag: &mut [u8], timestamp: i64) {
    let timestamp = (timestamp as u32).to_be_bytes();
    tag[4..7].copy_from_slice(&timestamp[1..]);
    tag[7] = timestamp[0];
}

fn extend_output(output: &mut Vec<u8>, bytes: &[u8], capacity_hint: usize) {
    if output.is_empty() {
        output.reserve(capacity_hint);
    }
    output.extend_from_slice(bytes);
}

fn extend_tag(output: &mut Vec<u8>, tag: &[u8], capacity_hint: usize, timestamp: Option<i64>) {
    if let Some(timestamp) = timestamp {
        if output.is_empty() {
            output.reserve(capacity_hint);
        }
        let start = output.len();
        output.extend_from_slice(tag);
        write_timestamp(&mut output[start..start + FLV_TAG_HEADER_BYTES], timestamp);
    } else {
        extend_output(output, tag, capacity_hint);
    }
}

fn extend_shifted_tag(
    output: &mut Vec<u8>,
    tag: &[u8],
    capacity_hint: usize,
    rebase: RebaseState,
    timestamp: i64,
) {
    let timestamp = match rebase {
        RebaseState::Active { .. } => Some(timestamp),
        RebaseState::Idle | RebaseState::WaitingForKeyframe => None,
    };
    extend_tag(output, tag, capacity_hint, timestamp);
}

fn is_audio_sequence_header(data: &[u8]) -> bool {
    data.len() >= 2 && data[0] >> 4 == 10 && data[1] == 0
}

fn is_video_sequence_header(data: &[u8]) -> bool {
    data.len() >= 2 && matches!(data[0] & 0x0f, 7 | 12) && data[1] == 0
}

fn is_video_keyframe(data: &[u8]) -> bool {
    data.first().is_some_and(|byte| byte >> 4 == 1)
}

#[cfg(test)]
mod tests {
    use super::{FLV_TAG_AUDIO, FLV_TAG_SCRIPT, FLV_TAG_VIDEO, FlvSplicer, MAX_TAG_BYTES};

    fn tag(tag_type: u8, timestamp: i64, data: &[u8]) -> Vec<u8> {
        let mut tag = vec![tag_type, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        let length = (data.len() as u32).to_be_bytes();
        tag[1..4].copy_from_slice(&length[1..]);
        let timestamp = (timestamp as u32).to_be_bytes();
        tag[4..7].copy_from_slice(&timestamp[1..]);
        tag[7] = timestamp[0];
        tag.extend_from_slice(data);
        tag.extend_from_slice(&(11_u32 + data.len() as u32).to_be_bytes());
        tag
    }

    fn stream(tags: &[Vec<u8>]) -> Vec<u8> {
        let mut stream = b"FLV\x01\x01\0\0\0\x09\0\0\0\0".to_vec();
        for tag in tags {
            stream.extend_from_slice(tag);
        }
        stream
    }

    fn output_tags(bytes: &[u8]) -> Vec<(u8, i64, Vec<u8>)> {
        let mut cursor = if bytes.starts_with(b"FLV") {
            let data_offset = u32::from_be_bytes([bytes[5], bytes[6], bytes[7], bytes[8]]) as usize;
            data_offset + 4
        } else {
            0
        };
        let mut tags = Vec::new();
        while cursor + 11 <= bytes.len() {
            let data_size = ((bytes[cursor + 1] as usize) << 16)
                | ((bytes[cursor + 2] as usize) << 8)
                | bytes[cursor + 3] as usize;
            let total = 11 + data_size;
            if cursor + total + 4 > bytes.len() {
                break;
            }
            let tag = &bytes[cursor..cursor + total];
            let timestamp = ((tag[4] as i64) << 16)
                | ((tag[5] as i64) << 8)
                | tag[6] as i64
                | ((tag[7] as i64) << 24);
            tags.push((tag[0] & 0x1f, timestamp, tag[11..].to_vec()));
            cursor += total + 4;
        }
        tags
    }

    fn assert_track_monotonic(tags: &[(u8, i64, Vec<u8>)], tag_type: u8) {
        let mut last = None;
        for (_, timestamp, _) in tags.iter().filter(|(kind, _, _)| *kind == tag_type) {
            if let Some(previous) = last {
                assert!(*timestamp > previous, "{tag_type} DTS 未递增");
            }
            last = Some(*timestamp);
        }
    }

    #[test]
    fn fixture_uses_standard_flv_layout() {
        let tag = tag(FLV_TAG_AUDIO, 0x0102_0304, b"x");
        assert_eq!(tag.len(), 16);
        assert_eq!(&tag[1..4], [0, 0, 1]);
        assert_eq!(&tag[4..7], [2, 3, 4]);
        assert_eq!(tag[7], 1);
        assert_eq!(&tag[12..], &[0, 0, 0, 12]);
    }

    #[test]
    fn continuation_keeps_one_header_and_filters_reconnected_initial_tags() {
        let metadata = tag(FLV_TAG_SCRIPT, 0, b"metadata");
        let audio_config = tag(FLV_TAG_AUDIO, 12, b"\xaf\x00\x12\x10");
        let video_config = tag(FLV_TAG_VIDEO, 4_177, b"\x17\x00\0\0\0");
        let first = stream(&[
            metadata.clone(),
            audio_config.clone(),
            video_config.clone(),
            tag(FLV_TAG_AUDIO, 10_000, b"\xaf\x01audio"),
            tag(FLV_TAG_VIDEO, 10_010, b"\x27\x01video"),
        ]);
        let second = stream(&[
            metadata,
            audio_config,
            video_config,
            tag(FLV_TAG_AUDIO, 10_000, b"\xaf\x01overlap"),
            tag(FLV_TAG_VIDEO, 10_010, b"\x27\x01overlap"),
            tag(FLV_TAG_AUDIO, 10_020, b"\xaf\x01next"),
            tag(FLV_TAG_VIDEO, 10_030, b"\x27\x01next"),
        ]);

        let mut relay = FlvSplicer::default();
        assert_eq!(relay.push(&first, true).unwrap(), first);
        relay.begin_connection();
        let continued = relay.push(&second, false).unwrap();
        assert!(!continued.starts_with(b"FLV"));
        assert!(!continued.windows(8).any(|window| window == b"metadata"));
        assert!(
            !continued
                .windows(4)
                .any(|window| window == b"\xaf\x00\x12\x10")
        );
        assert!(
            !continued
                .windows(5)
                .any(|window| window == b"\x17\x00\0\0\0")
        );
        assert!(
            !continued
                .windows(9)
                .any(|window| window == b"\xaf\x01overlap")
        );
        assert!(
            !continued
                .windows(9)
                .any(|window| window == b"\x27\x01overlap")
        );
        assert!(continued.windows(6).any(|window| window == b"\xaf\x01next"));
        assert!(continued.windows(6).any(|window| window == b"\x27\x01next"));
    }

    #[test]
    fn truncated_tag_is_held_until_complete() {
        let audio = tag(FLV_TAG_AUDIO, 1, b"\xaf\x01payload");
        let mut input = stream(&[tag(FLV_TAG_SCRIPT, 0, b"metadata"), audio.clone()]);
        input.truncate(input.len() - 2);
        let mut relay = FlvSplicer::default();
        assert!(relay.push(&input, true).unwrap().len() < input.len());
        let tail = audio[audio.len() - 2..].to_vec();
        let output = relay.push(&tail, true).unwrap();
        assert!(output.windows(7).any(|window| window == b"payload"));
    }

    #[test]
    fn every_split_boundary_preserves_mixed_tag_output() {
        let input = stream(&[
            tag(FLV_TAG_SCRIPT, 0, b"metadata"),
            tag(FLV_TAG_AUDIO, 12, b"\xaf\x00\x12\x10"),
            tag(3, 0, b"ignored-unknown"),
            tag(FLV_TAG_VIDEO, 4_177, b"\x17\x00config"),
            tag(FLV_TAG_AUDIO, 10_000, b"\xaf\x01audio"),
            tag(FLV_TAG_VIDEO, 10_010, b"\x27\x01video"),
        ]);
        let mut whole_relay = FlvSplicer::default();
        let expected = whole_relay.push(&input, true).unwrap();

        for split in 0..=input.len() {
            let mut relay = FlvSplicer::default();
            let mut actual = relay.push(&input[..split], true).unwrap();
            actual.extend(relay.push(&input[split..], true).unwrap());
            assert_eq!(actual, expected, "split at byte {split}");
        }
    }

    #[test]
    fn invalid_previous_size_and_oversized_tag_are_rejected() {
        let audio = tag(FLV_TAG_AUDIO, 1, b"\xaf\x01payload");
        let mut invalid_previous = stream(&[audio]);
        let previous_offset = invalid_previous.len() - 4;
        invalid_previous[previous_offset..].fill(0);
        assert_eq!(
            FlvSplicer::default()
                .push(&invalid_previous, true)
                .unwrap_err(),
            "斗鱼 FLV PreviousTagSize 不匹配"
        );

        let mut oversized = stream(&[]);
        oversized.push(FLV_TAG_VIDEO);
        let size = (MAX_TAG_BYTES as u32 + 1).to_be_bytes();
        oversized.extend_from_slice(&size[1..]);
        oversized.extend_from_slice(&[0; 7]);
        assert_eq!(
            FlvSplicer::default().push(&oversized, true).unwrap_err(),
            "斗鱼 FLV tag 超出长度上限"
        );
    }

    #[test]
    fn changed_sequence_header_stops_continuation() {
        let mut relay = FlvSplicer::default();
        let first = stream(&[
            tag(FLV_TAG_AUDIO, 12, b"\xaf\x00\x12\x10"),
            tag(FLV_TAG_VIDEO, 4_177, b"\x17\x00config-a"),
        ]);
        relay.push(&first, true).unwrap();
        relay.begin_connection();
        let second = stream(&[
            tag(FLV_TAG_AUDIO, 12, b"\xaf\x00\x12\x10"),
            tag(FLV_TAG_VIDEO, 4_177, b"\x17\x00config-b"),
        ]);
        assert!(relay.push(&second, false).is_err());
    }

    #[test]
    fn small_overlap_is_dropped_but_large_backward_jump_stops() {
        let mut relay = FlvSplicer::default();
        let first = stream(&[
            tag(FLV_TAG_VIDEO, 4_177, b"\x17\x00config"),
            tag(FLV_TAG_VIDEO, 200_000, b"\x27\x01video"),
        ]);
        relay.push(&first, true).unwrap();

        relay.begin_connection();
        let overlap = stream(&[
            tag(FLV_TAG_VIDEO, 4_177, b"\x17\x00config"),
            tag(FLV_TAG_VIDEO, 195_000, b"\x27\x01overlap"),
            tag(FLV_TAG_VIDEO, 205_000, b"\x27\x01next"),
        ]);
        let output = relay.push(&overlap, false).unwrap();
        assert!(!output.windows(9).any(|window| window == b"\x27\x01overlap"));
        assert!(output.windows(6).any(|window| window == b"\x27\x01next"));

        relay.begin_connection();
        let backward = stream(&[
            tag(FLV_TAG_VIDEO, 4_177, b"\x17\x00config"),
            tag(FLV_TAG_VIDEO, 180_000, b"\x27\x01old"),
        ]);
        assert!(relay.push(&backward, false).is_err());
    }

    #[test]
    fn repeated_overlap_cannot_hide_a_large_backward_jump() {
        let mut relay = FlvSplicer::default();
        let first = stream(&[
            tag(FLV_TAG_VIDEO, 4_177, b"\x17\x00config"),
            tag(FLV_TAG_VIDEO, 200_000, b"\x27\x01video"),
        ]);
        relay.push(&first, true).unwrap();

        relay.begin_connection();
        let overlap_then_backward = stream(&[
            tag(FLV_TAG_VIDEO, 4_177, b"\x17\x00config"),
            tag(FLV_TAG_VIDEO, 199_000, b"\x27\x01overlap-1"),
            tag(FLV_TAG_VIDEO, 189_000, b"\x27\x01old"),
        ]);
        assert!(relay.push(&overlap_then_backward, false).is_err());
    }

    #[test]
    fn first_keyframe_start_keeps_headers_and_drops_leading_inter_frames() {
        let headers = [
            tag(FLV_TAG_AUDIO, 0, b"\xaf\x00config"),
            tag(FLV_TAG_VIDEO, 0, b"\x17\x00config"),
        ];
        let mut input = stream(&headers);
        let mut expected = input.clone();
        input.extend(tag(FLV_TAG_AUDIO, 950, b"\xaf\x01early"));
        input.extend(tag(FLV_TAG_VIDEO, 970, b"\x27\x01early"));
        let keyframe_offset = input.len();
        for packet in [
            tag(FLV_TAG_VIDEO, 1000, b"\x17\x01key"),
            tag(FLV_TAG_AUDIO, 1010, b"\xaf\x01audio"),
            tag(FLV_TAG_VIDEO, 1030, b"\x27\x01video"),
        ] {
            expected.extend_from_slice(&packet);
            input.extend(packet);
        }
        let mut splicer = FlvSplicer::default();
        splicer.begin_rebased_connection();
        let mut output = Vec::new();
        output.extend(splicer.push(&input[..keyframe_offset], true).unwrap());
        #[cfg(feature = "flv-remux")]
        assert_eq!(splicer.video_dts(), None);
        for chunk in input[keyframe_offset..].chunks(7) {
            output.extend(splicer.push(chunk, true).unwrap());
        }
        #[cfg(feature = "flv-remux")]
        assert_eq!(splicer.video_dts(), Some((1_000, 1_030)));
        assert_eq!(output, expected);
    }

    #[test]
    fn rebased_connection_waits_for_keyframe_and_shifts_av_together() {
        let audio_config = b"\xaf\x00\x12\x10";
        let video_config = b"\x17\x00config";
        let mut relay = FlvSplicer::default();
        relay
            .push(
                &stream(&[
                    tag(FLV_TAG_AUDIO, 12, audio_config),
                    tag(FLV_TAG_VIDEO, 4_177, video_config),
                    tag(FLV_TAG_AUDIO, 1_000, b"\xaf\x01first-audio"),
                    tag(FLV_TAG_VIDEO, 1_010, b"\x27\x01first-video"),
                ]),
                true,
            )
            .unwrap();

        relay.begin_rebased_connection();
        let output = relay
            .push(
                &stream(&[
                    tag(FLV_TAG_AUDIO, 12, audio_config),
                    tag(FLV_TAG_VIDEO, 4_177, video_config),
                    tag(FLV_TAG_AUDIO, 0, b"\xaf\x01early-audio"),
                    tag(FLV_TAG_VIDEO, 5, b"\x27\x01early-video"),
                    tag(FLV_TAG_VIDEO, 10, b"\x17\x01keyframe"),
                    tag(FLV_TAG_AUDIO, 20, b"\xaf\x01audio"),
                    tag(FLV_TAG_VIDEO, 30, b"\x27\x01video"),
                ]),
                false,
            )
            .unwrap();

        for dropped in [b"early-audio".as_slice(), b"early-video".as_slice()] {
            assert!(
                !output.windows(dropped.len()).any(|part| part == dropped),
                "关键帧前媒体不应输出"
            );
        }
        let tags = output_tags(&output);
        assert_eq!(
            tags.iter()
                .map(|(_, timestamp, _)| *timestamp)
                .collect::<Vec<_>>(),
            [1_011, 1_021, 1_031]
        );
        assert_eq!(tags[0].1 - 10, tags[1].1 - 20);
        assert_eq!(tags[0].1 - 10, tags[2].1 - 30);
        #[cfg(feature = "flv-remux")]
        assert_eq!(relay.video_dts(), Some((1_010, 1_031)));
    }

    #[test]
    fn rebased_connection_keeps_each_track_monotonic() {
        let video_config = b"\x17\x00config";
        let mut relay = FlvSplicer::default();
        relay
            .push(
                &stream(&[
                    tag(FLV_TAG_VIDEO, 4_177, video_config),
                    tag(FLV_TAG_AUDIO, 1_000, b"\xaf\x01first-audio"),
                    tag(FLV_TAG_VIDEO, 1_010, b"\x27\x01first-video"),
                ]),
                true,
            )
            .unwrap();

        relay.begin_rebased_connection();
        let output = relay
            .push(
                &stream(&[
                    tag(FLV_TAG_VIDEO, 4_177, video_config),
                    tag(FLV_TAG_VIDEO, 10, b"\x17\x01keyframe"),
                    tag(FLV_TAG_VIDEO, 20, b"\x27\x01next"),
                    tag(FLV_TAG_VIDEO, 20, b"\x27\x01duplicate"),
                    tag(FLV_TAG_AUDIO, 30, b"\xaf\x01audio"),
                    tag(FLV_TAG_AUDIO, 25, b"\xaf\x01backward"),
                    tag(FLV_TAG_AUDIO, 40, b"\xaf\x01next-audio"),
                ]),
                false,
            )
            .unwrap();

        let tags = output_tags(&output);
        for dropped in [
            b"\x27\x01duplicate".as_slice(),
            b"\xaf\x01backward".as_slice(),
        ] {
            assert!(
                !output.windows(dropped.len()).any(|part| part == dropped),
                "非单调媒体不应输出"
            );
        }
        assert_track_monotonic(&tags, FLV_TAG_AUDIO);
        assert_track_monotonic(&tags, FLV_TAG_VIDEO);
    }

    #[test]
    fn rebased_connection_is_chunk_boundary_independent() {
        let video_config = b"\x17\x00config";
        let first = stream(&[
            tag(FLV_TAG_VIDEO, 4_177, video_config),
            tag(FLV_TAG_AUDIO, 1_000, b"\xaf\x01first-audio"),
            tag(FLV_TAG_VIDEO, 1_010, b"\x27\x01first-video"),
        ]);
        let second = stream(&[
            tag(FLV_TAG_VIDEO, 4_177, video_config),
            tag(FLV_TAG_AUDIO, 0, b"\xaf\x01early-audio"),
            tag(FLV_TAG_VIDEO, 10, b"\x17\x01keyframe"),
            tag(FLV_TAG_AUDIO, 20, b"\xaf\x01audio"),
            tag(FLV_TAG_VIDEO, 30, b"\x27\x01video"),
        ]);
        let mut whole = FlvSplicer::default();
        whole.push(&first, true).unwrap();
        whole.begin_rebased_connection();
        let expected = whole.push(&second, false).unwrap();

        for split in 0..=second.len() {
            let mut relay = FlvSplicer::default();
            relay.push(&first, true).unwrap();
            relay.begin_rebased_connection();
            let mut actual = relay.push(&second[..split], false).unwrap();
            actual.extend(relay.push(&second[split..], false).unwrap());
            assert_eq!(actual, expected, "split at byte {split}");
        }
    }

    #[test]
    fn rebased_connection_rejects_changed_sequence_headers() {
        let mut relay = FlvSplicer::default();
        relay
            .push(
                &stream(&[
                    tag(FLV_TAG_AUDIO, 12, b"\xaf\x00\x12\x10"),
                    tag(FLV_TAG_VIDEO, 4_177, b"\x17\x00config-a"),
                ]),
                true,
            )
            .unwrap();
        relay.begin_rebased_connection();
        let changed = stream(&[
            tag(FLV_TAG_AUDIO, 12, b"\xaf\x00\x12\x10"),
            tag(FLV_TAG_VIDEO, 4_177, b"\x17\x00config-b"),
            tag(FLV_TAG_VIDEO, 10, b"\x17\x01keyframe"),
        ]);
        assert_eq!(
            relay.push(&changed, false).unwrap_err(),
            "斗鱼 FLV 续接的视频配置发生变化"
        );
    }
}
