import { cleanup, List, signal, Text, View } from "nsh";
import { Button, Icon } from "../ui";
import { errorMessage } from "./liveModel";
import type { LiveCastApi, LiveCastDevice, LiveCastStatus, LiveCastTarget } from "./types";

export function LiveRoomCastPanel(props: { api: LiveCastApi; target?: LiveCastTarget | null }) {
  const checking = signal(true);
  const status = signal<LiveCastStatus | null>(null);
  const devices = signal<LiveCastDevice[] | null>(null);
  const searching = signal(false);
  const searchError = signal<string | null>(null);
  const actionError = signal<string | null>(null);
  const pending = signal<string | null>(null);
  let disposed = false;
  cleanup(() => { disposed = true; });

  async function search() {
    if (searching() || disposed) return;
    searching.set(true);
    devices.set(null);
    searchError.set(null);
    try {
      const found = await props.api.searchDevices();
      if (!disposed) devices.set(found);
    } catch (error) {
      if (!disposed) searchError.set(errorMessage(error, "搜索失败，请确认已连接同一局域网。"));
    } finally {
      if (!disposed) searching.set(false);
    }
  }

  async function refreshStatus() {
    try {
      const current = await props.api.status();
      if (!disposed) status.set(current);
    } catch (error) {
      if (!disposed) actionError.set(errorMessage(error, "无法读取投屏状态。"));
    }
  }

  void refreshStatus().then(() => {
    if (disposed) return;
    checking.set(false);
    if (!status()) void search();
  });

  async function connect(device: LiveCastDevice) {
    const target = props.target;
    if (disposed || !target || pending() || checking()) return;
    pending.set(device.location);
    actionError.set(null);
    try {
      const current = await props.api.cast(device.location, target);
      if (!disposed) status.set(current);
    } catch (error) {
      if (disposed) return;
      await refreshStatus();
      if (!disposed) actionError.set(errorMessage(error, "无法投屏，请重试或更换线路。"));
    } finally {
      if (!disposed) pending.set(null);
    }
  }

  async function disconnect() {
    if (disposed || pending() || checking()) return;
    pending.set("stop");
    actionError.set(null);
    try {
      await props.api.stop();
      if (!disposed) status.set(null);
    } catch (error) {
      if (disposed) return;
      await refreshStatus();
      if (!disposed) actionError.set(errorMessage(error, "无法断开投屏，请重试。"));
    } finally {
      if (!disposed) pending.set(null);
    }
  }

  const busy = () => checking() || pending() !== null;

  return (
    <View testID="live-cast-panel" class="mt-1.5 flex-col gap-2 rounded-(--radius) border border-media-controls-foreground/10 p-3">
      <View class="flex-row items-center justify-between gap-2">
        <Text role="header" class="text-sm font-semibold text-media-controls-foreground">投屏到电视</Text>
        <Button
          variant="media"
          size="compact"
          label="搜索设备"
          disabled={busy() || searching()}
          testID="live-cast-search"
          onPress={() => void search()}
        />
      </View>

      <If when={status()}>
        {(current) => (
          <View class="flex-row items-center justify-between gap-2">
            <View class="min-w-0 flex-1 gap-0.5">
              <Text
                testID="live-cast-status"
                accessibilityLiveRegion="polite"
                class="truncate text-sm font-medium text-media-controls-foreground"
              >
                {`正在投屏到 ${current().deviceName}`}
              </Text>
              <If when={current().title}>
                <Text class="truncate text-sm text-media-controls-foreground/75">{current().title}</Text>
              </If>
            </View>
            <Button
              variant="media"
              size="compact"
              label="断开投屏"
              loading={pending() === "stop"}
              disabled={busy()}
              testID="live-cast-stop"
              onPress={() => void disconnect()}
            />
          </View>
        )}
      </If>

      <If when={checking() || searching()}>
        <Text accessibilityLiveRegion="polite" class="text-sm text-media-controls-foreground/80">
          {checking() ? "正在读取投屏状态" : "正在搜索同一局域网的设备"}
        </Text>
      </If>
      <If when={!checking() && !props.target && !status()}>
        <Text class="text-sm text-media-controls-foreground/80">当前没有可投屏的直播线路。</Text>
      </If>
      <If when={searchError() || actionError()}>
        {(error) => (
          <Text testID="live-cast-error" role="alert" class="text-sm text-media-controls-foreground">
            {error()}
          </Text>
        )}
      </If>
      <If when={devices()?.length === 0}>
        <Text accessibilityLiveRegion="polite" class="text-sm text-media-controls-foreground/80">
          未找到设备。请确认电视与电脑在同一局域网，并开启 DLNA。
        </Text>
      </If>
      <If when={(devices()?.length ?? 0) > 0}>
        <List
          each={devices() ?? []}
          keyExtractor={(device) => device.location}
          estimatedItemSize={32}
          style={{ height: Math.min(devices()?.length ?? 0, 5) * 32 }}
          accessibilityLabel="可投屏设备"
          contentClass="gap-1"
        >
          {(device) => (
            <Button
              variant="media"
              size="compact"
              class="w-full min-w-0 justify-start px-2"
              accessibilityLabel={`投屏到 ${device().name}`}
              testID={`live-cast-device-${device().usn}`}
              loading={pending() === device().location}
              disabled={!props.target || busy()}
              onPress={() => void connect(device())}
            >
              <Icon name="iptv" size={16} tone="media" />
              <Text class="min-w-0 truncate text-sm text-media-controls-foreground">
                {pending() === device().location ? `正在连接 ${device().name}` : device().name}
              </Text>
            </Button>
          )}
        </List>
      </If>
    </View>
  );
}
