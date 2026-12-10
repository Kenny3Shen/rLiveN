import { reduceMotion, Text, View, type TextStyle, type ViewStyle } from "nsh";

const START_SECONDS = 0.4;
const INTERVAL_SECONDS = 1.2;
const TRAVEL_SECONDS = 6.2;
const TRACK_COUNT = 3;
const TRACK_HEIGHT = 42;
const TRACK_TOP = 12;
const FONT_SIZE = 16;
const EDGE_GAP = 10;
const MAX_TEXT_LENGTH = 24;

const COLORS = {
  text: ["#ffffff", "#9be7ff", "#ffe08a"] as const,
  background: "rgba(5, 10, 18, 0.78)",
  border: "rgba(255, 255, 255, 0.16)",
  shadow: "0 2px 8px rgba(0, 0, 0, 0.55)",
} as const;

const SAMPLE_TEXTS = [
  "弹幕叠层测试",
  "原生弹幕在视频之上滚动",
  "0.4 秒开始，每 1.2 秒投放",
  "三条轨道按时间独立调度",
  "暂停时位置停在当前时间",
  "跳转后按时间重新计算",
  "没有后台定时器，也没有 DOM",
  "按时间保留活动弹幕",
  "视口裁剪，触摸事件穿透",
  "亮字暗底，暗色画面可读",
] as const;

type Sample = {
  id: string;
  text: string;
  start: number;
  track: number;
  color: string;
};

function limitText(value: string) {
  const chars = Array.from(value);
  if (chars.length <= MAX_TEXT_LENGTH) {
    return value;
  }
  return `${chars.slice(0, MAX_TEXT_LENGTH - 1).join("")}…`;
}

function estimateTextWidth(value: string) {
  let width = 0;
  for (const char of Array.from(value)) {
    width += /^[\u0000-\u00ff]$/.test(char) ? FONT_SIZE * 0.6 : FONT_SIZE;
  }
  return width + 18;
}

const SAMPLES: readonly Sample[] = SAMPLE_TEXTS.map((text, index) => ({
  id: `danmaku-${index}`,
  text: limitText(text),
  start: START_SECONDS + index * INTERVAL_SECONDS,
  track: index % TRACK_COUNT,
  color: COLORS.text[index % COLORS.text.length],
}));

const MAX_SAMPLE_WIDTH = Math.max(...SAMPLES.map((sample) => estimateTextWidth(sample.text)));

const overlayStyle: ViewStyle = {
  position: "absolute",
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  zIndex: 1,
  overflow: "hidden",
  pointerEvents: "none",
};

const textStyle: TextStyle = {
  position: "absolute",
  left: 0,
  paddingHorizontal: 9,
  paddingVertical: 4,
  borderWidth: 1,
  borderColor: COLORS.border,
  borderRadius: 7,
  backgroundColor: COLORS.background,
  boxShadow: COLORS.shadow,
  fontSize: FONT_SIZE,
  fontWeight: "700",
  lineHeight: 21,
  numberOfLines: 1,
  textOverflow: "clip",
};

function safeTime(time: number) {
  return Number.isFinite(time) ? Math.max(0, time) : 0;
}

function safeWidth(width: number) {
  return Number.isFinite(width) ? Math.max(0, width) : 0;
}

function isSampleVisible(time: number, sample: Sample) {
  const lifetime = reduceMotion() ? TRACK_COUNT * INTERVAL_SECONDS : TRAVEL_SECONDS;
  return time >= sample.start && time < sample.start + lifetime;
}

function sampleStyle(time: number, width: number, sample: Sample): TextStyle {
  const progress = Math.max(0, Math.min(1, (time - sample.start) / TRAVEL_SECONDS));
  const travel = width + MAX_SAMPLE_WIDTH + EDGE_GAP * 2;
  const translateX = reduceMotion() ? EDGE_GAP : width + EDGE_GAP - progress * travel;

  return {
    top: TRACK_TOP + sample.track * TRACK_HEIGHT,
    maxWidth: Math.max(96, Math.min(480, width - 32)),
    color: sample.color,
    translate: [translateX, 0],
  };
}

export function Danmaku(props: { time: number; width: number; enabled: boolean }) {
  return (
    <If when={props.enabled}>
      <View testID="danmaku-overlay" style={overlayStyle}>
        <Each of={SAMPLES} key={(sample) => sample.id}>
          {(sample) => (
            <If when={isSampleVisible(safeTime(props.time), sample())}>
              <Text
                testID={sample().id}
                style={[
                  textStyle,
                  sampleStyle(safeTime(props.time), safeWidth(props.width), sample()),
                ]}
              >
                {sample().text}
              </Text>
            </If>
          )}
        </Each>
      </View>
    </If>
  );
}
