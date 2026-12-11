import type { AnchorFollowApi } from "../follow/types";

/**
 * 多画面入口使用的主播关注接口。
 *
 * App 组装层现有工厂名为 `createAnchorFollowsApi`，返回类型为
 * `AnchorFollowApi`；这里保留入口约定的名字，避免调用方再做类型断言。
 */
export type AnchorFollowsApi = AnchorFollowApi;
