import { cleanup, signal, View } from "nsh";
import type { ViewRef } from "nsh";
import { Badge } from "../ui";
import { SettingsEntryListEditor, SettingsEntryListManageButton } from "./SettingsEntryListEditor";
import { SettingsLabel, SettingsRow } from "./SettingsSectionFrame";

const id = "settings-live-captions-hotwords";
const hotwords = {
  title: "热词",
  noun: "热词",
  insensitive: true,
  placeholder: "输入热词，回车添加",
  empty: "还没有热词。",
  entryMaxLength: 80,
  maxEntries: 100,
};

export function CaptionHotwordsSetting(props: {
  entries: readonly string[];
  compact?: boolean;
  supported: boolean;
  saving: boolean;
  onChange: (entries: string[]) => void;
  onDialogOpenChange: (open: boolean) => void;
}) {
  const open = signal(false);
  const disabled = () => props.saving || !props.supported;
  let manageButton: ViewRef | null = null;
  let focusTimer: ReturnType<typeof setTimeout> | undefined;

  function show() {
    if (disabled() || open()) return;
    clearTimeout(focusTimer);
    open.set(true);
    props.onDialogOpenChange(true);
  }

  function close() {
    if (!open()) return;
    open.set(false);
    props.onDialogOpenChange(false);
    focusTimer = setTimeout(() => {
      focusTimer = undefined;
      if (!open()) manageButton?.focus();
    }, 0);
  }

  cleanup(() => {
    clearTimeout(focusTimer);
    if (open()) props.onDialogOpenChange(false);
  });

  return (
    <>
      <SettingsRow
        testID={`${id}-row`}
        compact={props.compact}
        title={
          <View class="min-w-0 flex-row items-center gap-1.5">
            <SettingsLabel
              compact={props.compact}
              title={props.supported ? "热词" : "热词（xASR 不支持）"}
              hint={props.supported
                ? "帮助识别专有名词；编辑后自动保存。"
                : "已保存的热词会保留，切换回 Qwen3-ASR 后可继续编辑。"}
            />
            <If when={props.entries.length > 0}>
              <Badge pill tone="secondary" label={`${props.entries.length} / ${hotwords.maxEntries}`} />
            </If>
          </View>
        }
        control={
          <SettingsEntryListManageButton
            id={id}
            title={hotwords.title}
            compact={props.compact}
            disabled={disabled()}
            viewRef={(view) => { manageButton = view; }}
            onPress={show}
          />
        }
      />
      <If when={open()}>
        <SettingsEntryListEditor
          id={id}
          config={hotwords}
          entries={props.entries}
          saving={disabled()}
          onCommit={(entries) => {
            if (disabled()) return false;
            props.onChange(entries);
            return true;
          }}
          onClose={close}
        />
      </If>
    </>
  );
}
