import { cleanup, signal, Text, View } from "nsh";
import { isHttpUrl } from "../features/iptv/playlistSource";
import { Button, Dialog, Input } from "../ui";

export function CustomSourceDialog(props: {
  savedUrl: string | null;
  readFailed: boolean;
  onSave: (url: string | null) => Promise<void>;
  onClose: () => void;
}) {
  const draft = signal(props.savedUrl ?? "");
  const saving = signal(false);
  const error = signal(props.readFailed ? "无法读取已保存的频道源" : "");
  let disposed = false;
  cleanup(() => { disposed = true; });

  async function save(next: string | null) {
    if (saving()) return;
    if (next !== null && !isHttpUrl(next)) {
      error.set("请输入 HTTP 或 HTTPS 地址");
      return;
    }
    error.set("");
    saving.set(true);
    try {
      await props.onSave(next);
      if (!disposed) props.onClose();
    } catch {
      if (!disposed) error.set("保存失败，请确认本机数据库可写后重试");
    } finally {
      if (!disposed) saving.set(false);
    }
  }

  function saveDraft() {
    if (draft().trim()) void save(draft().trim());
  }

  return (
    <Dialog
      testID="iptv-custom-source-dialog"
      backdropTestID="iptv-custom-source-backdrop"
      accessibilityLabel="自定义频道源"
      animation="fade"
      class="w-128 max-w-full p-5"
      closeOnBackdropPress={!saving()}
      closeOnEscape={!saving()}
      onOpenChange={({ open }) => { if (!open) props.onClose(); }}
    >
      <View class="gap-4">
        <Text role="header" class="text-lg font-semibold text-foreground">自定义频道源</Text>
        <View class="gap-2">
          <Text class="text-sm font-medium text-foreground">M3U 地址</Text>
          <Input
            testID="iptv-custom-source-url"
            accessibilityLabel="M3U 地址"
            placeholder="https://example.com/playlist.m3u"
            value={draft()}
            keyboardType="url"
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect={false}
            autoFocus
            readonly={saving()}
            onChange={({ value }) => { draft.set(value); error.set(""); }}
            onSubmit={saveDraft}
            class="h-9 min-h-0 py-0"
          />
          <If when={error()}>
            <Text role="alert" class="text-sm text-destructive">{error()}</Text>
          </If>
        </View>
        <View class="flex-row items-center justify-end gap-2">
          <If when={props.savedUrl !== null}>
            <Button
              label="清除地址"
              size="sm"
              variant="ghost"
              class="mr-auto"
              disabled={saving()}
              onPress={() => void save(null)}
            />
          </If>
          <Button label="取消" size="sm" disabled={saving()} onPress={props.onClose} />
          <Button
            label={saving() ? "正在保存" : "保存地址"}
            size="sm"
            variant="primary"
            loading={saving()}
            disabled={!draft().trim()}
            onPress={saveDraft}
          />
        </View>
      </View>
    </Dialog>
  );
}
