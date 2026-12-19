import { linkedSignal, resource, signal, Text, View } from "nsh";
import { Recording, type NativeRecordingPreferences } from "rlive-native";
import { formatByteSize } from "../shared/formatByteSize";
import { Button, Input, Switch } from "../ui";
import { recordingMessage } from "../recording/recordingController";
import { SettingsRow, SettingsSectionFrame, settingsSwitchStyle } from "./SettingsSectionFrame";
import { isMobile } from "../shell/device";

const fields = [
  { key: "maxConcurrent", title: "最大同时录制路数", min: 1, max: 6 },
  { key: "splitMinutes", title: "自动分割时长（分钟，0 为关闭）", min: 0, max: 1440 },
  { key: "timeoutSeconds", title: "FFmpeg 读写超时（秒）", min: 3, max: 60 },
  { key: "reconnectSeconds", title: "最大重连延迟（秒）", min: 1, max: 60 },
  { key: "hlsRetries", title: "HLS 分片重试次数", min: 0, max: 20 },
] as const;

const inputClass = `rounded-lg border border-border bg-background px-3 text-foreground outline-none focus:ring-2 focus:ring-ring ${isMobile ? "min-h-12 text-base" : "h-9 text-sm"}`;

export function RecordingSettingsSection() {
  const preferences = resource(() => Recording.preferences());
  const storage = resource(() => Recording.storage());
  const path = linkedSignal(() => storage()?.path ?? "");
  const draft = linkedSignal<Partial<Record<(typeof fields)[number]["key"], string>>>(() => {
    const loaded = preferences();
    return loaded ? Object.fromEntries(fields.map((field) => [field.key, String(loaded[field.key])])) : {};
  });
  const includeDanmaku = linkedSignal(() => preferences()?.includeDanmaku ?? true);
  const busy = signal(false);
  const feedback = signal<{ error: boolean; text: string; retry?: () => void } | null>(null);

  async function operation(task: () => Promise<unknown>, message: string, retryTask = task) {
    if (busy()) return;
    busy.set(true);
    feedback.set(null);
    try {
      await task();
      if (message) feedback.set({ text: message, error: false });
    } catch (error) {
      feedback.set({
        text: recordingMessage(error),
        error: true,
        retry: () => void operation(retryTask, message, retryTask),
      });
    } finally {
      busy.set(false);
    }
  }

  function savePreferences(includeDanmakuValue = includeDanmaku()) {
    const next = { includeDanmaku: includeDanmakuValue } as NativeRecordingPreferences;
    for (const field of fields) {
      const value = draft()[field.key]?.trim() ?? "";
      const parsed = Number(value);
      if (!/^\d+$/.test(value) || parsed < field.min || parsed > field.max) {
        feedback.set({ text: `「${field.title}」请输入 ${field.min} 至 ${field.max} 的整数。`, error: true });
        return;
      }
      next[field.key] = parsed;
    }
    const task = async () => {
      await Recording.savePreferences(next);
      await preferences.refetch();
    };
    void operation(task, "");
  }

  function changeStorage(next: string | null) {
    const task = async () => {
      await Recording.setStorage(next);
      await storage.refetch();
    };
    void operation(task, "录制保存位置已更新");
  }

  return (
    <>
      <SettingsSectionFrame
        title="录制任务"
        hint="开关即时保存；数值输入按 Enter 或离开字段后自动保存。"
        testID="recording-settings-task"
      >
        <If when={preferences()}>
          <SettingsRow title="默认包含弹幕" control={
            <Switch {...settingsSwitchStyle} accessibilityLabel="默认包含弹幕" checked={includeDanmaku()} disabled={busy()} onChange={({ checked }) => {
              includeDanmaku.set(checked);
              savePreferences(checked);
            }} />
          } />
          <Each of={fields} key={(field) => field.key}>
            {(field) => (
              <SettingsRow title={field().title} last={field().key === "hlsRetries"} control={
                <Input
                  class={`${inputClass} ${isMobile ? "w-28" : "w-24"}`}
                  value={draft()[field().key] ?? ""}
                  disabled={busy()}
                  accessibilityLabel={field().title}
                  onChange={({ value }) => {
                    draft.update((current) => ({ ...current, [field().key]: value }));
                    feedback.set(null);
                  }}
                  onBlur={() => savePreferences()}
                  onSubmit={() => savePreferences()}
                />
              } />
            )}
          </Each>
        </If>
        <If when={preferences.state() === "errored"}>
          <SettingsRow title={recordingMessage(preferences.error())} last control={<Button label="重试" size="sm" onPress={() => void preferences.refetch()} />} />
        </If>
      </SettingsSectionFrame>

      <SettingsSectionFrame title="保存位置" testID="recording-settings-storage">
        <If when={storage()}>
          {(current) => (
            <View class="gap-3 p-4">
              <Text class="text-sm text-muted-foreground">{current().availableBytes == null ? "无法读取可用空间" : `可用空间 ${formatByteSize(current().availableBytes!)}`}</Text>
              <Input class={inputClass} value={path()} disabled={busy()} accessibilityLabel="录制保存目录" onChange={({ value }) => path.set(value)} />
              <View class="flex-row flex-wrap justify-end gap-2">
                <Button label="打开目录" size="sm" disabled={busy()} onPress={() => void Recording.revealStorage().catch((error) => feedback.set({ text: recordingMessage(error), error: true }))} />
                <Button label="恢复默认" size="sm" disabled={busy() || current().isDefault} onPress={() => changeStorage(null)} />
                <Button label="移动录制到此目录" size="sm" variant="primary" class={isMobile ? "w-full" : undefined} disabled={busy() || !path().trim() || path().trim() === current().path} onPress={() => changeStorage(path().trim())} />
              </View>
            </View>
          )}
        </If>
        <If when={storage.state() === "errored"}>
          <SettingsRow title={recordingMessage(storage.error())} last control={<Button label="重试" size="sm" onPress={() => void storage.refetch()} />} />
        </If>
      </SettingsSectionFrame>
      <If when={feedback()}>
        {(result) => (
          <View class="flex-row items-center gap-3 px-4 py-2">
            <Text
              role={result().error ? "alert" : undefined}
              accessibilityLiveRegion="polite"
              class={result().error ? "min-w-0 flex-1 text-sm text-destructive" : "min-w-0 flex-1 text-sm text-foreground"}
            >
              {result().text}
            </Text>
            <If when={result().retry}>
              <Button label="重试" size="sm" disabled={busy()} onPress={() => result().retry?.()} />
            </If>
          </View>
        )}
      </If>
    </>
  );
}
