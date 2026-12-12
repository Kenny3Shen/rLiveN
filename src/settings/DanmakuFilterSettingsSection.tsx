import { cleanup, computed, effect, keymap, List, resource, signal, Text, View } from "nsh";
import type { Accessor, JSX, Resource, ViewRef } from "nsh";
import { Button as BaseButton, Input, Sheet, Switch } from "nsh/base";
import { currentWindow } from "nsh/desktop";
import { Settings, type DanmakuFilter } from "rlive-native";
import { DANMAKU_MERGE_WINDOW_SECONDS_MAX, DANMAKU_MERGE_WINDOW_SECONDS_MIN } from "../shared/danmakuAggregation";
import {
  DANMAKU_BLOCKED_USERS_MAX,
  DANMAKU_SHIELD_ENTRY_MAX_LENGTH,
  normalizeDanmakuFilterEntries,
} from "../shared/danmakuFilter";
import { Badge, Button, Icon, type IconName } from "../ui";
import { controlMotion } from "../ui/motion";
import { SettingsLabel, SettingsRow, SettingsSectionFrame, settingsSwitchStyle } from "./SettingsSectionFrame";
import { SettingsSlider } from "./SettingsSlider";

const lists = {
  shieldWords: {
    id: "shield-words", title: "屏蔽词", noun: "屏蔽词", insensitive: true,
    placeholder: "输入要屏蔽的词，回车添加", empty: "还没有屏蔽词。",
    hint: "隐藏含有这些词的聊天和礼物信息，不区分大小写。",
  },
  blockedUsers: {
    id: "blocked-users", title: "屏蔽用户", noun: "昵称", insensitive: false,
    placeholder: "输入要屏蔽的昵称，回车添加", empty: "还没有屏蔽用户。",
    hint: "按昵称精确匹配，区分大小写。",
  },
} as const;

export type FilterList = keyof typeof lists;
const listKeys = ["shieldWords", "blockedUsers"] as const;
const listId = (key: FilterList) => `settings-danmaku-${lists[key].id}`;

const manageButtonClass = `flex shrink-0 flex-row items-center justify-center gap-2 outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 h-7 rounded-lg px-2.5 border border-border bg-card text-foreground hover:bg-muted active:bg-muted/80 ${controlMotion} w-[47.6px] rounded-[9.6px] bg-background px-0`;

function EntryAction(props: {
  icon: IconName;
  label: string;
  testID?: string;
  compact?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Button
      variant="ghost" size="iconXs"
      class={props.compact ? "size-6 rounded-[9px]" : "size-7 rounded-[9.6px]"}
      accessibilityLabel={props.label} testID={props.testID}
      disabled={props.disabled} onPress={props.onPress}
    >
      <Icon name={props.icon} size={16} tone="foreground" />
    </Button>
  );
}

function EntryInput(props: {
  id: string;
  label: string;
  value: string;
  placeholder?: string;
  editing?: boolean;
  autoFocus?: boolean;
  pending: boolean;
  onChange: (value: string) => void;
  onSubmit: () => void;
  children?: JSX.Element;
}) {
  return (
    <View testID={`${props.id}-group`} class="h-8 min-w-0 flex-row items-center rounded-(--radius) border border-border bg-background pr-1">
      <Input
        testID={props.id} accessibilityLabel={props.label} value={props.value} placeholder={props.placeholder}
        readonly={props.pending} autoFocus={props.editing || props.autoFocus} selectTextOnFocus={props.editing}
        autoComplete="off" autoCorrect={false} submitBehavior="submit"
        class="h-[30px] min-w-0 flex-1 rounded-(--radius) bg-transparent pl-2.5 text-sm leading-5 text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        onChange={({ value }) => props.onChange(value)} onSubmit={props.onSubmit}
      />
      {props.children}
    </View>
  );
}

type FilterListEditorProps = {
  field: FilterList;
  entries: readonly string[];
  saving: boolean;
  saveError: boolean;
  onCommit: (entries: string[]) => Promise<boolean>;
  onClose: () => void;
};

function FilterListEditor(props: FilterListEditorProps & { inline: boolean }) {
  const window = currentWindow();
  const config = lists[props.field];
  const id = listId(props.field);
  const draft = signal("");
  const editing = signal<string | null>(null);
  const revision = signal("");
  const error = signal<string | null>(null);
  const atCapacity = () => props.field === "blockedUsers" && props.entries.length >= DANMAKU_BLOCKED_USERS_MAX;

  function cancelEdit() {
    editing.set(null);
    error.set(null);
  }

  async function commit(value: string, original?: string) {
    if (props.saving) return;
    const entry = value.trim();
    const key = (item: string) => config.insensitive ? item.toLowerCase() : item;
    if (!entry) return error.set(`${config.noun}不能为空`);
    if (entry !== original && Array.from(entry).length > DANMAKU_SHIELD_ENTRY_MAX_LENGTH) {
      return error.set(`${config.noun}最多 ${DANMAKU_SHIELD_ENTRY_MAX_LENGTH} 个字符`);
    }
    if (props.entries.some((item) => item !== original && key(item) === key(entry))) {
      return error.set(`${config.noun}「${entry}」已在列表中`);
    }
    if (original === undefined && atCapacity()) {
      return error.set(`已达 ${DANMAKU_BLOCKED_USERS_MAX} 条，请先删除不需要的昵称`);
    }
    error.set(null);
    const entries = original === undefined
      ? [...props.entries, entry]
      : props.entries.map((item) => item === original ? entry : item);
    if (entry === original || await props.onCommit(entries)) {
      if (original === undefined) draft.set("");
      else cancelEdit();
    }
  }

  function startEdit(entry: string) {
    revision.set(entry);
    error.set(null);
    editing.set(entry);
  }

  effect(() => {
    if (!props.inline) return;
    return keymap.bind("escape", () => {
      if (editing() !== null) cancelEdit();
      else props.onClose();
    }, { scope: "window", when: "always" });
  });

  const content = (
    <View
      testID={`${id}-drawer`}
      class={`h-full min-h-0 flex-col gap-3 p-4 ${props.inline ? "bg-popover" : ""}`}
    >
      <View
        class="h-7 shrink-0 flex-row items-center justify-between gap-2"
        style={props.inline ? undefined : { paddingRight: window.titleBar().right }}
      >
        <Text role="header" class="text-base font-medium leading-6 text-popover-foreground">{config.title}</Text>
        <EntryAction icon="chevron-right" label="关闭" testID={`${id}-close`} onPress={props.onClose} />
      </View>
      <EntryInput
        id={`${id}-input`} value={draft()} label={`添加${config.noun}`} placeholder={config.placeholder}
        autoFocus={props.inline} pending={props.saving}
        onChange={(value) => { draft.set(value); error.set(null); }} onSubmit={() => void commit(draft())}
      >
        <EntryAction
          compact icon="plus" label={`添加${config.noun}`} testID={`${id}-add`}
          disabled={!draft().trim() || props.saving} onPress={() => void commit(draft())}
        />
      </EntryInput>
      <If when={error() ?? (props.saveError ? "消息过滤未保存，请重试。" : null)}>
        {(message) => <Text role="alert" class="text-sm leading-5 text-destructive">{message()}</Text>}
      </If>
      <If when={props.entries.length === 0}>
        <View class={props.inline
          ? "min-h-0 flex-1 items-center justify-center px-4"
          : "min-h-32 items-center justify-center px-4 py-8"}
        >
          <Text class="text-lg font-medium text-muted-foreground">{config.empty}</Text>
        </View>
      </If>
      <If when={props.entries.length > 0}>
        <List
          testID={`${id}-entries`} each={props.entries} keyExtractor={(entry) => entry} estimatedItemSize={36}
          class={`overflow-hidden rounded-(--radius) border border-border-subtle ${props.inline ? "min-h-0 flex-1" : "shrink-0"}`}
          style={props.inline ? undefined : { height: Math.min(props.entries.length * 36 + 2, 288) }}
        >
          {(entry) => (
            <View class={`h-9 flex-row items-center gap-2 px-2 ${props.entries[0] !== entry() ? "border-t border-border-subtle" : ""}`}>
              <If when={editing() === entry()} else={
                <>
                  <Text class="min-w-0 flex-1 truncate text-sm leading-5 text-popover-foreground">{entry()}</Text>
                  <EntryAction icon="pencil" label={`编辑${entry()}`} disabled={props.saving} onPress={() => startEdit(entry())} />
                  <EntryAction icon="trash" label={`删除${entry()}`} disabled={props.saving} onPress={() => {
                    error.set(null);
                    void props.onCommit(props.entries.filter((item) => item !== entry()));
                  }} />
                </>
              }>
                <View class="min-w-0 flex-1">
                  <EntryInput
                    id={`${id}-edit-input`} editing value={revision()} label={`编辑${config.noun}`} pending={props.saving}
                    onChange={(value) => { revision.set(value); error.set(null); }} onSubmit={() => void commit(revision(), entry())}
                  >
                    <EntryAction compact icon="check" label={`保存${config.noun}`} disabled={!revision().trim() || props.saving} onPress={() => void commit(revision(), entry())} />
                    <EntryAction compact icon="x" label="取消编辑" onPress={cancelEdit} />
                  </EntryInput>
                </View>
              </If>
            </View>
          )}
        </List>
      </If>
    </View>
  );

  if (props.inline) return content;

  return (
    <Sheet
      side="right" open
      accessibilityLabel={config.title}
      popupClass="w-[448px] max-w-[90%] overflow-hidden rounded-l-[21.6px] border border-border bg-popover"
      backdropClass="bg-overlay"
      closeOnEscape={editing() === null}
      onCancel={cancelEdit}
      onOpenChange={({ open }) => { if (!open) props.onClose(); }}
    >
      {content}
    </Sheet>
  );
}

function FilterListDrawer(props: FilterListEditorProps) {
  return <FilterListEditor {...props} inline={false} />;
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
    focusTarget.set(null);
    if (focusTimer !== undefined) clearTimeout(focusTimer);
    focusTimer = setTimeout(() => {
      focusTimer = undefined;
      if (active() !== null) return;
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

  function saveEntries(field: FilterList, entries: string[]) {
    return props.state.save(field === "shieldWords" ? { shieldWords: entries } : { blockedUsers: entries });
  }

  return (
    <SettingsSectionFrame
      testID="settings-danmaku-filter"
      title="消息过滤"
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
                  control={<BaseButton
                    ref={(node) => props.state.registerManageRef(key, node)}
                    class={manageButtonClass} testID={`${listId(key)}-manage`} accessibilityLabel={`管理${lists[key].title}`}
                    disabled={saving()} onPress={() => props.state.show(key)}
                  ><Text class="text-[12.8px] font-medium leading-[19.2px] text-foreground">管理</Text></BaseButton>}
                />
              );
              }}
            </Each>
            <If when={saveError() && active() === null}>
              <Text role="alert" class="px-4 pb-3 text-sm leading-5 text-destructive">消息过滤未保存，请重试。</Text>
            </If>
            <If when={props.presentation === "inline" ? null : active()}>
              {(field) => <FilterListDrawer field={field()} entries={filter()[field()]} saving={saving()} saveError={saveError()}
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
