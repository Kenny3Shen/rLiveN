use std::io::{self, Read, Write};

const PACKET_SIZE: usize = 188;
pub(super) const VIDEO_PID: u16 = 256;
pub(super) const AUDIO_PID: u16 = VIDEO_PID + 1;

pub(super) fn write_padding(mut input: impl Read, mut output: impl Write) -> io::Result<()> {
    let mut last_packet = [None; 5];
    let mut packet = [0; PACKET_SIZE];
    while input.read(&mut packet[..1])? != 0 {
        input.read_exact(&mut packet[1..])?;
        if packet[0] != 0x47 {
            return Err(io::Error::from(io::ErrorKind::InvalidData));
        }
        if packet[3] & 0x10 != 0 {
            let pid = u16::from_be_bytes([packet[1] & 0x1f, packet[2]]);
            let slot = match pid {
                0 => 0,
                17 => 1,
                4096 => 2,
                VIDEO_PID => 3,
                AUDIO_PID => 4,
                _ => continue,
            };
            last_packet[slot] = Some((pid, packet));
        }
    }
    for (pid, packet) in last_packet.into_iter().flatten() {
        let next = (packet[3] + 1) & 0x0f;
        if matches!(pid, VIDEO_PID | AUDIO_PID) {
            write_pes_padding(&mut output, pid, next)?;
        } else if next != 0 {
            repeat_psi_section(&mut output, packet, next)?;
        }
    }
    output.flush()
}

fn write_pes_padding(mut segment: impl Write, pid: u16, next: u8) -> io::Result<()> {
    let count = 16 - next;
    let length = (u16::from(count) * 184 - 6).to_be_bytes();
    let [high, low] = pid.to_be_bytes();
    for counter in next..16 {
        let mut packet = [0xff; PACKET_SIZE];
        packet[..4].copy_from_slice(&[0x47, high, low, 0x10 | counter]);
        if counter == next {
            packet[1] |= 0x40;
            packet[4..10].copy_from_slice(&[0, 0, 1, 0xbe, length[0], length[1]]);
        }
        segment.write_all(&packet)?;
    }
    Ok(())
}

fn repeat_psi_section(
    mut segment: impl Write,
    mut packet: [u8; PACKET_SIZE],
    next: u8,
) -> io::Result<()> {
    if packet[1] & 0x40 == 0 {
        return Err(io::Error::from(io::ErrorKind::InvalidData));
    }
    for counter in next..16 {
        packet[3] = (packet[3] & 0xf0) | counter;
        segment.write_all(&packet)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pads_each_pid_to_counter_zero_without_repeating_media() {
        let mut data = Vec::new();
        for header in [
            [0x47, 0x40, 0, 0x1e],
            [0x47, 0x41, 0, 0x1f],
            [0x47, 0x41, 1, 0x1d],
        ] {
            let mut packet = [0xff; PACKET_SIZE];
            packet[..4].copy_from_slice(&header);
            data.extend(packet);
        }
        let mut tail = Vec::new();
        write_padding(data.as_slice(), &mut tail).unwrap();
        let padding: Vec<_> = tail.chunks_exact(PACKET_SIZE).collect();
        assert_eq!(padding.len(), 19);
        assert_eq!(&padding[0][..4], &[0x47, 0x40, 0, 0x1f]);
        assert_eq!(
            &padding[1][..10],
            &[0x47, 0x41, 0, 0x10, 0, 0, 1, 0xbe, 0x0b, 0x7a]
        );
        assert_eq!(&padding[16][..4], &[0x47, 0x01, 0, 0x1f]);
        assert_eq!(
            &padding[17][..10],
            &[0x47, 0x41, 1, 0x1e, 0, 0, 1, 0xbe, 0x01, 0x6a]
        );
        assert_eq!(&padding[18][..4], &[0x47, 0x01, 1, 0x1f]);
    }
}
