import { effect, keymap, Scroll, signal, Text, View, type ViewRef } from "nsh";
import { isMobile } from "../shell/device";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { IconButton } from "./IconButton";
import { Popover } from "./Popover";

export function SearchPopup(props: {
  anchor: ViewRef | null;
  width: number;
  open: boolean;
  inputFocused: boolean;
  items: readonly string[];
  history?: { clear: () => void; remove: (keyword: string) => void };
  testID: string;
  onSelect: (keyword: string) => void;
  onClose: (returnFocus: boolean) => void;
  onFocusInput: () => void;
}) {
  const rows = new Map<string, ViewRef>();
  const focused = signal<string | null>(null);

  function move(step: number) {
    const items = props.items;
    const current = props.inputFocused ? null : focused();
    const index = current === null ? (step > 0 ? 0 : items.length - 1) : items.indexOf(current) + step;
    if (index < 0 || index >= items.length) props.onFocusInput();
    else rows.get(items[index])?.focus();
  }

  effect(() => {
    if (!props.open || (!props.inputFocused && focused() === null)) return;
    const options = { when: "always", forFocus: true, repeat: true } as const;
    const down = keymap.bind("down", () => move(1), options);
    const up = keymap.bind("up", () => move(-1), options);
    return () => { down(); up(); };
  });

  function remove(keyword: string) {
    const history = props.history;
    if (!history) return;
    const index = props.items.indexOf(keyword);
    const next = props.items[index + 1] ?? props.items[index - 1];
    if (!next) {
      history.remove(keyword);
      props.onClose(true);
      return;
    }
    rows.get(next)?.focus();
    requestAnimationFrame(() => history.remove(keyword));
  }

  return (
    <Popover
      class="absolute"
      anchor={props.anchor}
      open={props.open}
      placement="bottom"
      align="start"
      offset={6}
      margin={12}
      popupStyle={{ width: props.width || undefined }}
      onOpenChange={({ open, reason }) => {
        if (!open) props.onClose(reason === "cancel");
      }}
    >
      <View testID={props.testID} role="group" accessibilityLabel={props.history ? "最近搜索" : "搜索联想"}>
        <If when={props.history}>
          <View class={`flex-row items-center justify-between gap-2 border-b border-border-subtle ${isMobile ? "min-h-12 pl-3 pr-1" : "px-3 py-1.5"}`}>
            <Text role="header" accessibilityLevel={2} class="text-xs text-muted-foreground">
              最近搜索
            </Text>
            <Button
              label="清空"
              variant="ghost"
              size={isMobile ? "touch" : "compact"}
              accessibilityLabel="清空最近搜索"
              testID={props.testID + "-clear"}
              onPress={() => { props.history?.clear(); props.onClose(true); }}
            />
          </View>
        </If>
        <Scroll class="max-h-60" contentClass="px-1 py-1">
          <Each of={props.items} key={(keyword) => keyword}>
            {(keyword) => (
              <View class={`flex-row items-center ${isMobile ? "gap-2" : "gap-1"}`}>
                <Button
                  variant="row"
                  size={isMobile ? "touch" : "sm"}
                  class="min-w-0 flex-1 justify-start px-2"
                  accessibilityLabel={(props.history ? "复用最近搜索 " : "搜索联想 ") + keyword()}
                  viewRef={(node) => {
                    if (node) rows.set(keyword(), node);
                    else rows.delete(keyword());
                  }}
                  onFocusIn={() => focused.set(keyword())}
                  onFocusOut={() => focused.set(null)}
                  onPress={() => props.onSelect(keyword())}
                >
                  <Icon name={props.history ? "history" : "search"} size={isMobile ? 16 : 14} />
                  <Text class={`min-w-0 flex-1 truncate text-left text-foreground ${isMobile ? "text-base" : "text-sm"}`}>
                    {keyword()}
                  </Text>
                </Button>
                <If when={props.history}>
                  <IconButton
                    icon="trash"
                    label={`删除最近搜索 ${keyword()}`}
                    size={isMobile ? "touchIcon" : "iconXs"}
                    class={isMobile ? undefined : "mr-1"}
                    onPress={() => remove(keyword())}
                  />
                </If>
              </View>
            )}
          </Each>
        </Scroll>
      </View>
    </Popover>
  );
}
