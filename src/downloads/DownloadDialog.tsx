import { effect, Image, signal, Text, View } from "nsh";
import { Button, Dialog, Icon, Select } from "../ui";
import { downloadsApi, downloadMessage } from "./api";
import type { DownloadItem, DownloadTarget } from "./types";

function coverUrl(value: string | null | undefined): string | undefined {
  const source = (value ?? "").trim();
  if (source.startsWith("//")) return `https:${source}`;
  return /^https?:\/\//i.test(source) ? source : undefined;
}

export function DownloadDialog(props: {
  open: boolean;
  target: DownloadTarget | null;
  onOpenChange: (open: boolean) => void;
  onStarted?: (item: DownloadItem) => void;
}) {
  const selected = signal<string | null>(null);
  const busy = signal(false);
  const error = signal<string | null>(null);
  const qualities = () => props.target?.qualities ?? [];
  const availableQualities = () =>
    qualities().filter((quality) => quality.available !== false);
  const qualityItems = () =>
    qualities().map((quality) => ({
      value: String(quality.quality),
      title: quality.label,
      disabled: quality.available === false,
    }));
  const hasAvailableQuality = () => availableQualities().length > 0;
  const canSubmit = () => {
    const value = selected();
    if (value === null) return false;
    return availableQualities().some(
      (quality) => String(quality.quality) === value,
    );
  };

  effect(() => {
    const target = props.target;
    if (!props.open || !target) return;
    const available = target.qualities.filter(
      (quality) => quality.available !== false,
    );
    const preferred = available.find(
      (quality) => quality.quality === target.defaultQuality,
    );
    selected.set(
      preferred
        ? String(preferred.quality)
        : available[0]
          ? String(available[0].quality)
          : null,
    );
    error.set(null);
  });

  async function submit() {
    const target = props.target;
    if (!target || busy() || !canSubmit()) return;
    const quality = Number(selected());
    const chosen = target.qualities.find(
      (entry) => entry.quality === quality,
    );
    if (!Number.isInteger(quality) || !chosen || chosen.available === false) {
      error.set("请选择可用的清晰度。");
      return;
    }
    busy.set(true);
    error.set(null);
    try {
      const item = await downloadsApi.start({
        kind: target.kind,
        contentId: target.contentId,
        partId: target.partId,
        quality,
        title: target.title,
        cover: target.cover ?? "",
        author: target.author ?? "",
        duration: target.duration ?? 0,
      });
      props.onStarted?.(item);
      props.onOpenChange(false);
    } catch (reason) {
      error.set(downloadMessage(reason));
    } finally {
      busy.set(false);
    }
  }

  return (
    <Dialog
      testID="download-dialog"
      open={props.open}
      accessibilityLabel="下载当前集"
      class="absolute inset-0 items-center justify-center rounded-none border-0 bg-transparent shadow-none"
      closeOnBackdropPress={!busy()}
      closeOnEscape={!busy()}
      onOpenChange={({ open }) => {
        if (!open && !busy()) props.onOpenChange(false);
      }}
    >
      <View class="w-[460px] overflow-hidden rounded-xl border border-border bg-popover shadow-lg">
        <View class="border-b border-border px-4 py-3.5">
          <Text role="header" class="text-base font-semibold text-foreground">
            下载当前集
          </Text>
        </View>

        <View class="gap-3 p-4">
          <View
            testID="download-dialog-preview"
            class="flex-row items-center gap-3 rounded-(--radius) border border-border bg-muted/35 p-2.5"
          >
            <View
              testID="download-dialog-cover"
              class="relative h-[54px] w-24 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted"
            >
              <View class="absolute inset-0 items-center justify-center">
                <Icon name="video" size={20} tone="muted" />
              </View>
              <If when={coverUrl(props.target?.cover)}>
                {(url) => (
                  <Image
                    src={url()}
                    accessible={false}
                    class="absolute inset-0 h-full w-full object-cover"
                  />
                )}
              </If>
            </View>
            <View class="min-w-0 flex-1 gap-0.5">
              <Text class="truncate text-sm font-medium text-foreground">
                {props.target?.title ?? "未选择内容"}
              </Text>
              <Text class="truncate text-xs text-muted-foreground">
                {props.target?.author?.trim() || "Bilibili"}
              </Text>
              <If when={props.target?.partTitle}>
                {(part) => (
                  <Text class="truncate text-xs text-muted-foreground">
                    {part()}
                  </Text>
                )}
              </If>
            </View>
          </View>

          <View class="flex-row items-center gap-3">
            <Text class="shrink-0 text-sm font-medium text-foreground">
              画质
            </Text>
            <View class="min-w-0 flex-1">
              <Select
                testID="download-dialog-quality"
                items={qualityItems()}
                value={selected()}
                placeholder={hasAvailableQuality() ? "选择画质" : "没有可用画质"}
                disabled={busy() || !hasAvailableQuality()}
                accessibilityLabel="下载画质"
                offset={4}
                onChange={({ value }) => {
                  if (value !== null) selected.set(value);
                }}
              />
            </View>
          </View>

          <If when={error()}>
            {(message) => (
              <Text role="alert" class="text-sm text-destructive">
                {message()}
              </Text>
            )}
          </If>

          <If when={!hasAvailableQuality()}>
            <Text role="alert" class="text-sm text-destructive">
              当前身份没有可下载的画质，请先登录或开通大会员。
            </Text>
          </If>
        </View>

        <View class="flex-row justify-end gap-2 border-t border-border p-4">
          <Button
            label="取消"
            size="sm"
            testID="download-dialog-cancel"
            disabled={busy()}
            onPress={() => props.onOpenChange(false)}
          />
          <Button
            label="加入下载"
            size="sm"
            variant="primary"
            testID="download-dialog-confirm"
            loading={busy()}
            disabled={!canSubmit()}
            onPress={() => void submit()}
          />
        </View>
      </View>
    </Dialog>
  );
}
