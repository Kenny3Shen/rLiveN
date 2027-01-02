import { computed, effect, Keyboard, linkedSignal, resource, signal, View, type InputRef, type ViewRef } from "nsh";
import type { SearchHistoryStore } from "../shared/searchHistoryStore";
import { isMobile } from "../shell/device";
import { IconButton } from "./IconButton";
import { compactSearchLayout, createSearchLinkTimer, SearchInput } from "./SearchField";
import { SearchPopup } from "./SearchPopup";
import { browseSearchFrameClass } from "./styles";

export function BrowseSearchField(props: {
  testID: string;
  source: string;
  history: SearchHistoryStore;
  historyType: "视频" | "IPTV";
  placeholder: string;
  label: string;
  submitLabel: string;
  direct?: boolean;
  suggest?: (source: string, term: string) => Promise<string[]>;
  autoFocus?: boolean;
  value: string;
  query: string;
  inputRef: (node: InputRef | null) => void;
  onChange: (keyword: string) => void;
  onSearch: () => void;
  onClear: () => void;
}) {
  const anchor = signal<ViewRef | null>(null);
  const width = signal(0);
  const inputFocused = signal(false);
  const composing = signal(false);
  const editing = linkedSignal(() => {
    props.source;
    return false;
  });
  const keyword = computed(() => props.value.trim());
  const isLink = () => props.direct || keyword().includes("://");
  const suggestions = resource(
    () => editing() && !composing() && props.suggest && keyword() && !isLink()
      ? { source: props.source, term: keyword(), suggest: props.suggest }
      : undefined,
    async ({ source, term, suggest }, { signal }) => {
      await new Promise<void>((resolve) => setTimeout(resolve, 220));
      if (signal.aborted) return [];
      return suggest(source, term);
    },
  );
  const items = computed(() => {
    const term = keyword().toLowerCase();
    if (!term) return props.history.entries();
    if (isLink() || suggestions.loading()) return [];
    const candidates = suggestions.state() === "ready" ? suggestions() : undefined;
    if (candidates?.length) return candidates;
    return props.history.entries().filter((entry) => entry.toLowerCase().includes(term)).slice(0, 6);
  });
  const open = () => editing() && !composing() && !compactSearchLayout() && items().length > 0;
  const beginEditing = () => {
    if (!keyword() || keyword() !== props.query) editing.set(true);
  };
  let input: InputRef | null = null;
  let suppressFocus = false;
  const linkTimer = createSearchLinkTimer();

  effect(props.history.initialize);

  function close(returnFocus: boolean) {
    editing.set(false);
    if (returnFocus && input && !inputFocused()) {
      suppressFocus = true;
      input.focus();
    }
  }

  function submit(selected?: string) {
    if (composing()) return;
    linkTimer.cancel();
    close(selected !== undefined && !isMobile);
    if (selected !== undefined) props.onChange(selected);
    if (!isLink()) props.history.remember(keyword());
    props.onSearch();
    if (isMobile) Keyboard.dismiss();
  }

  function scheduleLink(value: string) {
    if (!isMobile || props.direct === undefined || composing() || !value.includes("://")) return linkTimer.cancel();
    const source = props.source;
    linkTimer.schedule(() => {
      if (props.source === source && props.value === value && props.direct) submit();
    });
  }

  return (
    <View
      testID={props.testID + "-frame"}
      ref={(node) => anchor.set(node)}
      onLayout={({ bounds }) => width.set(bounds.size.width)}
      onFocusOut={() => close(false)}
      class={browseSearchFrameClass}
    >
      <SearchInput
        testID={props.testID + "-input"}
        ref={(node) => { input = node; props.inputRef(node); }}
        value={props.value}
        onChange={({ value }) => { props.onChange(value); editing.set(true); scheduleLink(value); }}
        onTouchStart={beginEditing}
        onCompositionChange={({ composing: active }) => { composing.set(active); scheduleLink(props.value); }}
        onFocus={() => {
          inputFocused.set(true);
          if (!suppressFocus) beginEditing();
          suppressFocus = false;
        }}
        onBlur={() => inputFocused.set(false)}
        onSubmit={() => submit()}
        submitBehavior="submit"
        returnKeyType="search"
        autoFocus={props.autoFocus ?? true}
        autoCorrect={false}
        maxLength={300}
        placeholder={props.placeholder}
        accessibilityLabel={props.label}
        accessibilityState={{ expanded: open(), hasPopup: true }}
      />
      <If when={props.value.length > 0}>
        <IconButton
          icon="x"
          size={isMobile ? "searchIcon" : "iconXs"}
          iconSize={isMobile ? 16 : 14}
          label={"清除" + props.historyType + "搜索输入"}
          testID={props.testID + "-clear"}
          onPress={() => { linkTimer.cancel(); props.onClear(); editing.set(true); }}
        />
      </If>
      <IconButton
        icon="search"
        size={isMobile ? "searchIcon" : "iconXs"}
        iconSize={isMobile ? 18 : 16}
        label={props.submitLabel}
        testID={props.testID + "-submit"}
        onPress={() => submit()}
      />
      <SearchPopup
        anchor={anchor()}
        width={width()}
        open={open()}
        inputFocused={inputFocused()}
        items={items()}
        historyType={props.historyType}
        history={keyword() ? undefined : props.history}
        testID={props.testID + (keyword() ? "-suggestions" : "-history")}
        onFocusInput={() => input?.focus()}
        onClose={close}
        onSelect={submit}
      />
    </View>
  );
}
