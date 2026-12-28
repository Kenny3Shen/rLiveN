import { host, mount, signal, Text, View } from "nsh";
import { Button } from "../ui";
import { AppShell } from "./AppShell";

function TestEntry() {
  const params = host.params as {
    recordingCount?: number;
    iptvRecordingCount?: number;
    downloadCount?: number;
    updateAvailable?: boolean;
    expiredCookieDescription?: string;
  } | undefined;
  const recordingCount = signal(params?.recordingCount ?? 0);
  const iptvRecordingCount = signal(params?.iptvRecordingCount ?? 0);
  const downloadCount = signal(params?.downloadCount ?? 0);
  return (
    <AppShell
      updateAvailable={params?.updateAvailable === true}
      expiredCookieDescription={params?.expiredCookieDescription}
      activeRecordingCount={(source) => source === "live" ? recordingCount() : source === "iptv" ? iptvRecordingCount() : recordingCount() + iptvRecordingCount()}
      activeDownloadCount={() => downloadCount()}
      history={() => (
        <View testID="history-page" class="flex-1 p-4">
          <Text>观看记录</Text>
        </View>
      )}
      iptv={() => (
        <View testID="iptv-page" class="flex-1 p-4">
          <Text>IPTV</Text>
        </View>
      )}
      follow={(actions) => (
        <View testID="follow-page" class="flex-1 flex-col gap-2 p-4">
          <Text testID="follow-view">{actions.activeView()}</Text>
          <Button
            label="切到主播"
            testID="follow-test-select-anchors"
            onPress={() => actions.selectView("anchors")}
          />
          <Button
            label="打开主播房间"
            testID="follow-test-open-room"
            onPress={() => actions.openRoom({ siteId: "twitch", roomId: "alpha" })}
          />
          <Button
            label="清除活跃任务"
            testID="follow-test-clear-tasks"
            onPress={() => {
              recordingCount.set(0);
              iptvRecordingCount.set(0);
              downloadCount.set(0);
            }}
          />
        </View>
      )}
      settings={() => (
        <View testID="settings-page" class="flex-1 p-4">
          <Text>设置</Text>
        </View>
      )}
      live={(target, _openRoom, back) => (
        <View testID="live-page" class="flex-1 flex-col gap-2 p-4">
          <Text testID="live-target">
            {target() ? `${target()!.siteId}:${target()!.roomId}` : "无房间"}
          </Text>
          <Button label="返回" testID="live-back" onPress={back} />
        </View>
      )}
    />
  );
}

mount(() => <TestEntry />);
