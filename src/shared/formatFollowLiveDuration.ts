/**
 * 关注列表的开播时长文案。
 *
 * 原生房间侧栏与旧版关注页共用播放器控制栏的那份校验和阈值，避免两套
 * 文案在整点、跨天时出现差异；这里只保留关注域的旧导出名。
 */
export { formatLiveDurationText as formatFollowLiveDuration } from "./liveDuration";
