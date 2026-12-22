import { cleanup, effect, platform, Scroll, untracked, View } from "nsh";
import type { ScrollbarTheme } from "nsh/base";
import type { DanmakuAppearance, DanmakuFilter, LiveCaptionPreferences } from "rlive-native";
import { DanmakuAppearanceSettingsSection } from "../settings/DanmakuAppearanceSettingsSection";
import {
  createDanmakuFilterState,
  DanmakuFilterRuleEditor,
  DanmakuFilterSettingsContent,
} from "../settings/DanmakuFilterSettingsSection";
import { FeedbackToasts } from "../ui";
import { QualitySettingsSection } from "../settings/QualitySettingsSection";
import { LiveCaptionSettingsSection } from "../settings/LiveCaptionSettingsSection";
import type { LiveRoomSidebarOverlay } from "./LiveRoomSidebar";

const panelScrollbar: ScrollbarTheme = {
  mode: "always",
  vertical: {
    class: "absolute inset-y-0 right-0 w-2.5 px-0.5",
    thumbClass: "rounded-full bg-muted-foreground/40",
  },
};

export function LiveRoomSettingsPanel(props: {
  onAppearanceSaved: (appearance: DanmakuAppearance) => void;
  onFilterSaved: (filter: DanmakuFilter) => void;
  onCaptionSaved?: (preferences: LiveCaptionPreferences) => void;
  onDialogOpenChange: (open: boolean) => void;
  onOverlayChange: (overlay: LiveRoomSidebarOverlay | null) => void;
  showSuperChat?: boolean;
}) {
  const filter = createDanmakuFilterState({
    onDialogOpenChange: props.onDialogOpenChange,
    onSaved: props.onFilterSaved,
  });
  const editorOpen = () => filter.active() !== null;

  function closeRuleEditor() {
    const field = filter.active();
    filter.show(null);
    if (field !== null) filter.restoreManageFocus(field);
  }

  effect(() => {
    const field = filter.active();
    if (field === null) {
      untracked(() => props.onOverlayChange(null));
      return;
    }
    untracked(() =>
      props.onOverlayChange(() => (
        <View
          testID="live-room-danmaku-filter-editor"
          role="group"
          accessibilityLabel={field === "shieldWords" ? "管理屏蔽词" : "管理屏蔽用户"}
          focusable={false}
          class="absolute inset-0 z-30 bg-popover"
          onPress={() => undefined}
        >
          <DanmakuFilterRuleEditor field={field} state={filter} onClose={closeRuleEditor} />
        </View>
      )),
    );
  });

  cleanup(() => props.onOverlayChange(null));

  return (
    <View
      testID="live-room-settings-panel"
      accessibilityLabel="直播间设置"
      class="min-h-0 w-full min-w-0 flex-1"
    >
      <FeedbackToasts>
        <Scroll
          testID="live-room-settings-scroll"
          class="min-h-0 w-full flex-1"
          contentClass="flex-col gap-4 px-3 py-3"
          scrollbar={!platform.desktop ? false : panelScrollbar}
          scrollbarInset={{ top: 12, bottom: 12 }}
          disabled={editorOpen()}
          accessibilityElementsHidden={editorOpen()}
          importantForAccessibility={editorOpen() ? "no-hide-descendants" : "auto"}
        >
          <QualitySettingsSection compact />
          <LiveCaptionSettingsSection
            compact
            onSaved={props.onCaptionSaved}
            onDialogOpenChange={props.onDialogOpenChange}
          />
          <DanmakuAppearanceSettingsSection compact onSaved={props.onAppearanceSaved} />
          <DanmakuFilterSettingsContent
            state={filter}
            compact
            showSuperChat={props.showSuperChat}
            presentation="inline"
          />
        </Scroll>
      </FeedbackToasts>
    </View>
  );
}
