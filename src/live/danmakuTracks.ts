export function reserveFixedTrack(occupied: Set<number>, capacity: number) {
  for (let track = 0; track < capacity; track++) {
    if (occupied.has(track)) continue;
    occupied.add(track);
    return track;
  }
  return null;
}
