import { token } from "nsh";
import type { CanvasRenderingContext2D, TextStyle } from "nsh";
import theme from "../../theme.json";

const FONT_WEIGHT = 700;
const SHADOW_COLOR = theme.cssVars.theme["media-danmaku-shadow"];
const SHADOW_BLUR = 3;
const SHADOW_OFFSET_Y = 1;
export const DANMAKU_TEXT_SHADOW = `0 ${SHADOW_OFFSET_Y}px ${SHADOW_BLUR}px ${SHADOW_COLOR}`;

export function danmakuTextStyle(fontSize: number): TextStyle {
  return {
    fontFamily: token("font-sans"),
    fontWeight: FONT_WEIGHT,
    fontSize,
    lineHeight: fontSize * 1.35,
    numberOfLines: 1,
    textOverflow: "ellipsis",
    textShadow: DANMAKU_TEXT_SHADOW,
  };
}

export function danmakuCanvasFont(fontSize: number): string {
  return `${FONT_WEIGHT} ${fontSize}px ${token("font-sans")}`;
}

export function fitCanvasText(
  context: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string {
  if (maxWidth <= 0) return "";
  if (context.measureText(text).width <= maxWidth) return text;
  const ellipsis = "…";
  if (context.measureText(ellipsis).width > maxWidth) return "";
  const characters = Array.from(text);
  let low = 0;
  let high = characters.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const candidate = `${characters.slice(0, middle).join("")}${ellipsis}`;
    if (context.measureText(candidate).width <= maxWidth) low = middle;
    else high = middle - 1;
  }
  return `${characters.slice(0, low).join("")}${ellipsis}`;
}

export function paintCanvasText(
  context: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  stroke: number,
  color: string,
) {
  if (text.length === 0) return;
  if (stroke > 0) {
    context.strokeStyle = theme.cssVars.theme["media-danmaku-stroke"];
    context.lineWidth = stroke * 2;
    context.strokeText(text, x, y);
  }
  context.save();
  context.shadowColor = SHADOW_COLOR;
  context.shadowBlur = SHADOW_BLUR;
  context.shadowOffsetY = SHADOW_OFFSET_Y;
  context.fillStyle = color;
  context.fillText(text, x, y);
  context.restore();
}
