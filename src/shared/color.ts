function channelLuminance(value: number): number {
  const srgb = value / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(color: string): number {
  const channel = (offset: number) => channelLuminance(Number.parseInt(color.slice(offset, offset + 2), 16));
  return channel(1) * 0.2126 + channel(3) * 0.7152 + channel(5) * 0.0722;
}
