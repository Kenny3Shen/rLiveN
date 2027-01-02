import { computed, effect, Keyboard, linkedSignal, resource, signal, View, type InputRef, type ViewRef } from "nsh";
import { Video } from "rlive-native";
import { isMobile } from "../shell/device";
import { IconButton } from "../ui";
import { compactSearchLayout, createSearchLinkTimer, SearchInput } from "../ui/SearchField";
import { SearchPopup } from "../ui/SearchPopup";
import { browseSearchFrameClass } from "../ui/styles";
import type { VideoSearchRoute } from "./routes";
import { videoSearchHistory } from "./videoSearchHistory";

export function VideoSearchBar(props: {
  site: VideoSearchRoute["site"];
  article: boolean;
  target: string;
  direct: boolean;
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
    props.site;
    return false;
  });
  const keyword = computed(() => props.value.trim());
  const isLink = () => props.direct || keyword().includes("://");
  const suggestions = resource(
    () => editing() && !composing() && !props.article && keyword() && !isLink()
      ? { site: props.site, term: keyword() }
      : undefined,
    async ({ site, term }, { signal }) => {
      await new Promise<void>((resolve) => setTimeout(resolve, 220));
      if (signal.aborted) return [];
      return Video.searchSuggestions(site, term);
    },
  );
  const items = computed(() => {
    const term = keyword().toLowerCase();
    if (!term) return videoSearchHistory.entries();
    if (isLink() || suggestions.loading()) return [];
    const candidates = suggestions.state() === "ready" ? suggestions() : undefined;
    if (candidates?.length) return candidates;
    return videoSearchHistory.entries().filter((entry) => entry.toLowerCase().includes(term)).slice(0, 6);
  });
  const open = () => editing() && !composing() && !compactSearchLayout() && items().length > 0;
  const beginEditing = () => {
    if (!keyword() || keyword() !== props.query) editing.set(true);
  };
  let input: InputRef | null = null;
  let suppressFocus = false;
  const linkTimer = createSearchLinkTimer();

  effect(videoSearchHistory.initialize);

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
    if (!isLink()) videoSearchHistory.remember(keyword());
    props.onSearch();
    if (isMobile) Keyboard.dismiss();
  }

  function scheduleLink(value: string) {
    if (!isMobile || composing() || !value.includes("://")) return linkTimer.cancel();
    const site = props.site;
    linkTimer.schedule(() => {
      if (props.site === site && props.value === value && props.direct) submit();
    });
  }

  return (
    <View
      testID="video-search-frame"
      ref={(node) => anchor.set(node)}
      onLayout={({ bounds }) => width.set(bounds.size.width)}
      onFocusOut={() => close(false)}
      class={browseSearchFrameClass}
    >
      <SearchInput
        testID="video-search-input"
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
        autoFocus
        autoCorrect={false}
        maxLength={300}
        placeholder={props.article ? "搜索 AcFun 文章" : "搜索视频或输入链接"}
        accessibilityLabel={"搜索" + props.target}
        accessibilityState={{ expanded: open(), hasPopup: true }}
      />
      <If when={props.value.length > 0}>
        <IconButton
          icon="x"
          size={isMobile ? "searchIcon" : "iconXs"}
          iconSize={isMobile ? 16 : 14}
          label="清除视频搜索输入"
          testID="video-search-clear"
          onPress={() => { linkTimer.cancel(); props.onClear(); editing.set(true); }}
        />
      </If>
      <IconButton
        icon="search"
        size={isMobile ? "searchIcon" : "iconXs"}
        iconSize={isMobile ? 18 : 16}
        label={props.article ? "搜索文章" : "搜索视频"}
        testID="video-search-submit"
        onPress={() => submit()}
      />
      <SearchPopup
        anchor={anchor()}
        width={width()}
        open={open()}
        inputFocused={inputFocused()}
        items={items()}
        historyType="视频"
        history={keyword() ? undefined : videoSearchHistory}
        testID={keyword() ? "video-search-suggestions" : "video-search-history"}
        onFocusInput={() => input?.focus()}
        onClose={close}
        onSelect={submit}
      />
    </View>
  );
}
