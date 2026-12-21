import { effect, keymap, List, signal, Text, View } from "nsh";
import type { JSX, ViewRef } from "nsh";
import { currentWindow } from "nsh/desktop";
import { Button, Icon, Input, Sheet, type IconName } from "../ui";
import { createEntrance } from "../ui/motion";
import { isMobile } from "../shell/device";

export function SettingsEntryListManageButton(props: {
  id: string;
  title: string;
  compact?: boolean;
  disabled?: boolean;
  viewRef?: (view: ViewRef | null) => void;
  onPress: () => void;
}) {
  return (
    <Button
      size="compact"
      class={`${isMobile ? (props.compact ? "h-7 min-w-11 px-2" : "min-w-12 px-2.5") : "w-[47.6px] px-0"} rounded-[9.6px] bg-background`}
      testID={`${props.id}-manage`}
      accessibilityLabel={`管理${props.title}`}
      disabled={props.disabled}
      viewRef={props.viewRef}
      onPress={props.onPress}
    >
      <Text class={`${isMobile && props.compact ? "text-xs leading-4" : "text-[12.8px] leading-[19.2px]"} font-medium text-foreground`}>管理</Text>
    </Button>
  );
}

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
      class={`${isMobile ? "size-8" : props.compact ? "size-6" : "size-7"} rounded-[9.6px]`}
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
    <View testID={`${props.id}-group`} class={`${isMobile ? "min-h-12" : "h-8"} min-w-0 flex-row items-center rounded-(--radius) border border-border bg-background pr-1`}>
      <Input
        testID={props.id} accessibilityLabel={props.label} value={props.value} placeholder={props.placeholder}
        readonly={props.pending} autoFocus={props.editing || props.autoFocus} selectTextOnFocus={props.editing}
        autoComplete="off" autoCorrect={false} submitBehavior="submit"
        class={`${isMobile ? "min-h-12 text-base" : "h-[30px] text-sm"} min-w-0 flex-1 rounded-(--radius) border-0 bg-transparent pl-2.5 leading-5 text-foreground focus-visible:ring-2 focus-visible:ring-ring`}
        onChange={({ value }) => props.onChange(value)} onSubmit={props.onSubmit}
      />
      {props.children}
    </View>
  );
}

export function SettingsEntryListEditor(props: {
  id: string;
  config: {
    title: string;
    noun: string;
    insensitive: boolean;
    placeholder: string;
    empty: string;
    entryMaxLength: number;
    maxEntries?: number;
  };
  entries: readonly string[];
  saving: boolean;
  saveError?: string;
  inline?: boolean;
  onCommit: (entries: string[]) => boolean | Promise<boolean>;
  onClose: () => void;
}) {
  const window = currentWindow();
  const config = props.config;
  const id = props.id;
  const draft = signal("");
  const editing = signal<string | null>(null);
  const revision = signal("");
  const error = signal<string | null>(null);
  const inlineEntrance = isMobile && props.inline ? createEntrance("forward") : undefined;
  const sheetOpen = signal(true);
  const canDismiss = () => editing() === null && !draft().trim() && !props.saving;

  function close() {
    if (isMobile && !props.inline) sheetOpen.set(false);
    else props.onClose();
  }

  function cancelEdit() {
    editing.set(null);
    error.set(null);
  }

  async function commit(value: string, original?: string) {
    if (props.saving) return;
    const entry = value.trim();
    const key = (item: string) => config.insensitive ? item.toLowerCase() : item;
    if (!entry) return error.set(`${config.noun}不能为空`);
    if (entry !== original && Array.from(entry).length > config.entryMaxLength) {
      return error.set(`${config.noun}最多 ${config.entryMaxLength} 个字符`);
    }
    if (props.entries.some((item) => item !== original && key(item) === key(entry))) {
      return error.set(`${config.noun}「${entry}」已在列表中`);
    }
    if (original === undefined && config.maxEntries !== undefined && props.entries.length >= config.maxEntries) {
      return error.set(`已达 ${config.maxEntries} 条，请先删除不需要的${config.noun}`);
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
    if (!props.inline && editing() === null) return;
    return keymap.bind("escape", () => {
      if (editing() !== null) cancelEdit();
      else if (props.inline) props.onClose();
    }, { scope: props.inline ? "window" : "app", when: "always" });
  });

  const content = (
    <View
      testID={`${id}-drawer`}
      class={`h-full min-h-0 flex-col gap-3 ${isMobile && !props.inline ? "px-4 pt-2" : "p-4"} ${props.inline ? "bg-popover" : ""}`}
      style={props.inline
        ? inlineEntrance
        : isMobile ? { paddingBottom: "calc(env(safe-area-inset-bottom) + 16px)" } : undefined}
    >
      <View
        class={`${isMobile ? "min-h-12" : "h-7"} shrink-0 flex-row items-center justify-between gap-2`}
        style={props.inline ? undefined : { paddingRight: window.titleBar().right }}
      >
        <Text role="header" class="text-base font-medium leading-6 text-popover-foreground">{config.title}</Text>
        <EntryAction icon={isMobile && !props.inline ? "x" : "chevron-right"} label="关闭" testID={`${id}-close`} onPress={close} />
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
      <If when={error() ?? props.saveError}>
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
          testID={`${id}-entries`} each={props.entries} keyExtractor={(entry) => entry} estimatedItemSize={isMobile ? 48 : 36}
          class={`overflow-hidden rounded-(--radius) border border-border-subtle ${props.inline || isMobile ? "min-h-0 flex-1" : "shrink-0"}`}
          style={props.inline || isMobile ? undefined : { height: Math.min(props.entries.length * 36 + 2, 288) }}
        >
          {(entry) => (
            <View class={`${isMobile ? "min-h-12" : "h-9"} flex-row items-center gap-2 px-2 ${props.entries[0] !== entry() ? "border-t border-border-subtle" : ""}`}>
              <If when={editing() === entry()} else={
                <>
                  <Text class={`min-w-0 flex-1 truncate ${isMobile ? "text-base" : "text-sm"} leading-5 text-popover-foreground`}>{entry()}</Text>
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
      side={isMobile ? "bottom" : "right"} open={sheetOpen()}
      closeOnSwipe={isMobile && canDismiss()}
      closeOnBackdropPress={!isMobile || canDismiss()}
      grabber={isMobile}
      grabberAccessibilityLabel={`调整${config.title}面板高度`}
      detents={isMobile ? [{ fraction: 0.72 }, "large"] : undefined}
      accessibilityLabel={config.title}
      popupClass={isMobile
        ? "max-h-full overflow-hidden rounded-t-[21.6px] border border-border bg-popover"
        : "w-[448px] max-w-[90%] overflow-hidden rounded-l-[21.6px] border border-border bg-popover"}
      backdropClass="bg-overlay"
      closeOnEscape={editing() === null}
      onCancel={cancelEdit}
      onOpenChange={({ open }) => { if (!open) close(); }}
      onClose={isMobile ? props.onClose : undefined}
    >
      {content}
    </Sheet>
  );
}
