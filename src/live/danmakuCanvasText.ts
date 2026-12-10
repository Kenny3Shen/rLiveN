import { token } from "nsh";
import type { CanvasRenderingContext2D } from "nsh";

export const DANMAKU_TEXT_SHADOW = "0 1px 2px rgba(0,0,0,.92), 0 0 3px rgba(0,0,0,.72)";

export function danmakuCanvasFont(fontSize: number): string {
  return `700 ${fontSize}px ${token("font-sans")}`;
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
    context.strokeStyle = "rgba(0,0,0,.92)";
    context.lineWidth = stroke;
    context.strokeText(text, x, y);
  }
  context.save();
  context.shadowColor = "rgba(0,0,0,.72)";
  context.shadowBlur = 3;
  context.shadowOffsetY = 1;
  context.fillStyle = color;
  context.fillText(text, x, y);
  context.restore();
}
