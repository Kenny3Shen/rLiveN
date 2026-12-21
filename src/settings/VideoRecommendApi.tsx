import { batch, effect, signal, Text, untracked, View } from "nsh";
import { Settings } from "rlive-native";
import { Button, useFeedback } from "../ui";
import { SettingsChoiceButton } from "./SettingsChoiceButton";

type Api = "app" | "web";
const saved = signal<Api | null>(null);
const pending = signal(false);
const failure = signal<"read" | Api | null>(null);

export const videoRecommendApi = () => saved();

async function update(api?: Api) {
  if (pending() || api === saved()) return;
  batch(() => { pending.set(true); failure.set(null); });
  try {
    const value = api ? await Settings.setVideoRecommendApi(api) : await Settings.getVideoRecommendApi();
    if (value !== "app" && value !== "web") throw new Error("无效的推荐接口");
    saved.set(value);
  } catch {
    failure.set(api ?? "read");
  } finally {
    pending.set(false);
  }
}

export function reloadVideoRecommendApi() {
  if (saved() || failure()) void update();
}

export function VideoRecommendApi(props: { settings?: boolean } = {}) {
  const notify = useFeedback("video-api");
  const inlineFailure = () => !props.settings || failure() === "read" ? failure() : null;
  effect(() => {
    const failed = failure();
    if (props.settings) notify(failed && failed !== "read" ? {
      kind: "error", text: "推荐接口保存失败，请重试。", retryLabel: "重试推荐接口设置", retry,
    } : null);
  });
  effect(() => untracked(() => { if (!saved()) void update(); }));
  function retry() {
    const failed = failure();
    if (failed) void update(failed === "read" ? undefined : failed);
  }
  return (
    <View role="group" accessibilityLabel="B 站推荐接口" class="flex-row items-center gap-1">
      <If when={inlineFailure()}>
        {(failed) => <Button variant="ghost" size="compact" testID="video-api-retry"
          accessibilityLabel="重试推荐接口设置" onPress={retry}>
          <Text role="alert" class="text-xs text-destructive">{failed() === "read" ? "读取失败，重试" : "保存失败，重试"}</Text>
        </Button>}
      </If>
      <If when={!inlineFailure()}>
        <SettingsChoiceButton label="App API" selected={saved() === "app"} testID="video-api-app"
          disabled={pending()} onPress={() => void update("app")} />
        <SettingsChoiceButton label="Web API" selected={saved() === "web"} testID="video-api-web"
          disabled={pending()} onPress={() => void update("web")} />
      </If>
    </View>
  );
}
