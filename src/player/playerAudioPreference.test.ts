import { expect, test } from "nsh/test";
import {
  playerAudioMuted,
  playerAudioVolumePercent,
  preparePlayerAudioForSystemVolume,
  setPlayerAudioVolume,
  togglePlayerAudioMute,
} from "./playerAudioPreference";

test("系统媒体音量手势会解除应用静音并把播放增益恢复为 100%", () => {
  setPlayerAudioVolume(35);
  togglePlayerAudioMute();
  expect(playerAudioMuted()).toBe(true);

  preparePlayerAudioForSystemVolume();
  expect(playerAudioMuted()).toBe(false);
  expect(playerAudioVolumePercent()).toBe(100);
});
