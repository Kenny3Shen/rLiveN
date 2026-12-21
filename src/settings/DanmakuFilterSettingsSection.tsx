import { cleanup, computed, effect, resource, signal, View } from "nsh";
import type { Accessor, Resource, ViewRef } from "nsh";
import { Settings, type DanmakuFilter } from "rlive-native";
import { DANMAKU_MERGE_WINDOW_SECONDS_MAX, DANMAKU_MERGE_WINDOW_SECONDS_MIN } from "../shared/danmakuAggregation";
import {
  DANMAKU_BLOCKED_USERS_MAX,
  DANMAKU_SHIELD_ENTRY_MAX_LENGTH,
  normalizeDanmakuFilterEntries,
} from "../shared/danmakuFilter";
import { Badge, Button, Switch, useFeedback } from "../ui";
import { SettingsEntryListEditor, SettingsEntryListManageButton } from "./SettingsEntryListEditor";
import { SettingsLabel, SettingsRow, SettingsSectionFrame, settingsSwitchStyle } from "./SettingsSectionFrame";
import { SettingsSlider } from "./SettingsSlider";

const lists = {
  shieldWords: {
    id: "shield-words", title: "屏蔽词", noun: "屏蔽词", insensitive: true,
    placeholder: "输入要屏蔽的词，回车添加", empty: "还没有屏蔽词。",
    hint: "隐藏含有这些词的聊天和礼物信息，不区分大小写。",
    entryMaxLength: DANMAKU_SHIELD_ENTRY_MAX_LENGTH,
  },
  blockedUsers: {
    id: "blocked-users", title: "屏蔽用户", noun: "昵称", insensitive: false,
    placeholder: "输入要屏蔽的昵称，回车添加", empty: "还没有屏蔽用户。",
    hint: "按昵称精确匹配，区分大小写。",
    entryMaxLength: DANMAKU_SHIELD_ENTRY_MAX_LENGTH, maxEntries: DANMAKU_BLOCKED_USERS_MAX,
  },
} as const;

export type FilterList = keyof typeof lists;
const listKeys = ["shieldWords", "blockedUsers"] as const;
const listId = (key: FilterList) => `settings-danmaku-${lists[key].id}`;

function FilterListEditor(props: {
  field: FilterList;
  entries: readonly string[];
  saving: boolean;
  saveError: boolean;
  inline?: boolean;
  onCommit: (entries: string[]) => Promise<boolean>;
  onClose: () => void;
}) {
  return (
    <SettingsEntryListEditor
      id={listId(props.field)}
      config={lists[props.field]}
      entries={props.entries}
      saving={props.saving}
      saveError={props.saveError ? "消息过滤未保存，请重试。" : undefined}
      inline={props.inline}
      onCommit={props.onCommit}
      onClose={props.onClose}
    />
  );
}

export type DanmakuFilterState = {
  loaded: Resource<DanmakuFilter>;
  saving: Accessor<boolean>;
  saveError: Accessor<boolean>;
  active: Accessor<FilterList | null>;
  mergeDraft: Accessor<number | null>;
  unreadable: Accessor<boolean>;
  mergeValue: () => number;
  setMergeDraft: (value: number) => void;
  save: (patch: Partial<DanmakuFilter>) => Promise<boolean>;
  commitMergeWindow: (value: number) => Promise<void>;
  show: (field: FilterList | null) => void;
  registerManageRef: (field: FilterList, ref: ViewRef | null) => void;
  restoreManageFocus: (field: FilterList) => void;
};

export function createDanmakuFilterState(props: {
  onDialogOpenChange: (open: boolean) => void;
  onSaved?: (filter: DanmakuFilter) => void;
}): DanmakuFilterState {
  const loaded = resource(async () => {
    const filter = await Settings.getDanmakuFilter();
    return {
      ...filter,
      shieldWords: normalizeDanmakuFilterEntries(filter.shieldWords, true),
    };
  });
  const saving = signal(false);
  const saveError = signal(false);
  const active = signal<FilterList | null>(null);
  const mergeDraft = signal<number | null>(null);
  const unreadable = computed(() => loaded.state() === "errored");
  const mergeValue = () => mergeDraft() ?? loaded()?.mergeWindowSeconds ?? 0;
  const manageRefs: Partial<Record<FilterList, ViewRef | null>> = {};
  const focusTarget = signal<FilterList | null>(null);
  let reportedDialogOpen = false;
  let focusTimer: number | undefined;

  function reportDialogOpen(open: boolean) {
    if (reportedDialogOpen === open) return;
    reportedDialogOpen = open;
    props.onDialogOpenChange(open);
  }

  cleanup(() => {
    if (focusTimer !== undefined) clearTimeout(focusTimer);
    if (reportedDialogOpen) {
      reportedDialogOpen = false;
      props.onDialogOpenChange(false);
    }
  });

  effect(() => {
    const field = focusTarget();
    if (field === null || active() !== null || saving()) return;
    if (focusTimer !== undefined) clearTimeout(focusTimer);
    focusTimer = setTimeout(() => {
      focusTimer = undefined;
      if (active() !== null || saving() || focusTarget() !== field) return;
      focusTarget.set(null);
      manageRefs[field]?.focus();
    }, 0);
  });

  async function save(patch: Partial<DanmakuFilter>) {
    const previous = loaded();
    if (saving() || !previous) return false;
    const next = { ...previous, ...patch };
    saving.set(true);
    saveError.set(false);
    try {
      const saved = await Settings.setDanmakuFilter(next);
      loaded.mutate(saved);
      props.onSaved?.(saved);
      return true;
    } catch {
      saveError.set(true);
      return false;
    } finally {
      saving.set(false);
    }
  }

  async function commitMergeWindow(value: number) {
    if (value !== loaded()?.mergeWindowSeconds) await save({ mergeWindowSeconds: value });
    mergeDraft.set(null);
  }

  function show(field: FilterList | null) {
    saveError.set(false);
    reportDialogOpen(field !== null);
    active.set(field);
  }

  function registerManageRef(field: FilterList, ref: ViewRef | null) {
    manageRefs[field] = ref;
  }

  function restoreManageFocus(field: FilterList) {
    focusTarget.set(field);
  }

  return {
    loaded,
    saving,
    saveError,
    active,
    mergeDraft,
    unreadable,
    mergeValue,
    setMergeDraft: mergeDraft.set,
    save,
    commitMergeWindow,
    show,
    registerManageRef,
    restoreManageFocus,
  };
}

export function DanmakuFilterSettingsContent(props: {
  state: DanmakuFilterState;
  compact?: boolean;
  showSuperChat?: boolean;
  video?: boolean;
  presentation?: "sheet" | "inline";
}) {
  const {
    loaded, saving, saveError, active, unreadable, mergeValue,
  } = props.state;

  const notify = useFeedback("settings-danmaku-filter-save");
  effect(() => {
    notify(saveError() && active() === null ? { kind: "error", text: "消息过滤未保存，请重试。" } : null);
  });

  function saveEntries(field: FilterList, entries: string[]) {
    return props.state.save(field === "shieldWords" ? { shieldWords: entries } : { blockedUsers: entries });
  }

  return (
    <SettingsSectionFrame
      testID="settings-danmaku-filter"
      title="消息过滤"
      compact={props.compact}
    >
      <If when={!loaded()}>
        <SettingsRow
          last
          title={unreadable() ? "无法读取消息过滤设置" : "正在读取消息过滤设置"}
          compact={props.compact}
          control={unreadable() ? (
            <Button label="重试" size="compact" onPress={() => void loaded.refetch()} />
          ) : undefined}
        />
      </If>
      <If when={loaded()}>
        {(filter) => (
          <>
            <If when={!props.video}>
            <SettingsRow
              testID="settings-danmaku-merge-window-row"
              compact={props.compact}
              title={
                <SettingsLabel
                  title="合并窗口"
                  hint="相同弹幕在此时间内合并计数，0 秒表示关闭。"
                  compact={props.compact}
                />
              }
              control={<SettingsSlider
                testID="settings-danmaku-merge-window" label="合并窗口"
                min={DANMAKU_MERGE_WINDOW_SECONDS_MIN} max={DANMAKU_MERGE_WINDOW_SECONDS_MAX}
                value={mergeValue()} displayValue={`${mergeValue()} 秒`} disabled={saving()}
                onPreview={props.state.setMergeDraft} onCommit={(value) => void props.state.commitMergeWindow(value)}
                compact={props.compact}
              />}
            />
            <SettingsRow
              testID="settings-danmaku-gift-row"
              compact={props.compact}
              title={
                <SettingsLabel
                  title="隐藏礼物信息"
                  hint="隐藏侧栏和飘屏中的礼物消息。"
                  compact={props.compact}
                />
              }
              control={<Switch {...settingsSwitchStyle} testID="settings-danmaku-filter-gifts"
                accessibilityLabel="隐藏礼物信息" checked={filter().filterGifts} disabled={saving()}
                onChange={({ checked }) => void props.state.save({ filterGifts: checked })} />}
            />
            <If when={props.showSuperChat !== false}>
              <SettingsRow
                testID="settings-danmaku-super-chat-row"
                compact={props.compact}
                title={
                  <SettingsLabel
                    title="显示醒目留言"
                    hint="在直播画面上单独展示 B站和 YouTube 的醒目留言；关闭后不再显示新收到的醒目留言。"
                    compact={props.compact}
                  />
                }
                control={<Switch {...settingsSwitchStyle} testID="settings-danmaku-super-chat"
                  accessibilityLabel="显示醒目留言" checked={filter().superChatEnabled ?? true} disabled={saving()}
                  onChange={({ checked }) => void props.state.save({ superChatEnabled: checked })} />}
              />
            </If>
            </If>
            <Each of={props.video ? ["shieldWords"] as const : listKeys} key={(entry) => entry}>
              {(entry) => {
              const key = entry();
              const count = () => filter()[key].length;
              return (
                <SettingsRow
                  testID={`${listId(key)}-row`} last={key === "blockedUsers" || props.video}
                  compact={props.compact}
                  title={<View class="flex-row items-center gap-1.5">
                    <SettingsLabel
                      title={lists[key].title}
                      hint={lists[key].hint}
                      compact={props.compact}
                    />
                    <If when={count() > 0}>
                      <Badge pill tone="secondary" label={key === "blockedUsers" ? `${count()} / ${DANMAKU_BLOCKED_USERS_MAX}` : `${count()}`} />
                    </If>
                  </View>}
                  control={<SettingsEntryListManageButton
                    id={listId(key)} title={lists[key].title}
                    compact={props.compact}
                    viewRef={(node) => props.state.registerManageRef(key, node)}
                    disabled={saving()} onPress={() => props.state.show(key)}
                  />}
                />
              );
              }}
            </Each>
            <If when={props.presentation === "inline" ? null : active()}>
              {(field) => <FilterListEditor field={field()} entries={filter()[field()]} saving={saving()} saveError={saveError()}
                onCommit={(entries) => saveEntries(field(), entries)} onClose={() => props.state.show(null)} />}
            </If>
          </>
        )}
      </If>
    </SettingsSectionFrame>
  );
}

export function DanmakuFilterSettingsSection(props: {
  onDialogOpenChange: (open: boolean) => void;
  onSaved?: (filter: DanmakuFilter) => void;
  compact?: boolean;
  showSuperChat?: boolean;
  video?: boolean;
}) {
  const state = createDanmakuFilterState({
    onDialogOpenChange: props.onDialogOpenChange,
    onSaved: props.onSaved,
  });

  return (
    <DanmakuFilterSettingsContent
      state={state}
      compact={props.compact}
      showSuperChat={props.showSuperChat}
      video={props.video}
      presentation="sheet"
    />
  );
}

export function DanmakuFilterRuleEditor(props: {
  field: FilterList;
  state: DanmakuFilterState;
  onClose: () => void;
}) {
  const entries = () => props.state.loaded()?.[props.field] ?? [];

  return (
    <FilterListEditor
      inline
      field={props.field}
      entries={entries()}
      saving={props.state.saving()}
      saveError={props.state.saveError()}
      onCommit={(next) => props.state.save(
        props.field === "shieldWords" ? { shieldWords: next } : { blockedUsers: next },
      )}
      onClose={props.onClose}
    />
  );
}
