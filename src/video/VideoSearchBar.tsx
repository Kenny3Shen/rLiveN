import { computed, effect, Keyboard, linkedSignal, resource, signal, View, type InputRef, type ViewRef } from "nsh";
import { Video } from "rlive-native";
import { isMobile } from "../shell/device";
import { IconButton } from "../ui";
import { SearchInput } from "../ui/SearchField";
import { SearchPopup } from "../ui/SearchPopup";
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
  const open = () => editing() && !composing() && items().length > 0;
  let input: InputRef | null = null;
  let suppressFocus = false;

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
    close(selected !== undefined && !isMobile);
    if (selected !== undefined) props.onChange(selected);
    if (!isLink()) videoSearchHistory.remember(keyword());
    props.onSearch();
    if (isMobile) Keyboard.dismiss();
  }

  return (
    <View
      ref={(node) => anchor.set(node)}
      onLayout={({ bounds }) => width.set(bounds.size.width)}
      onFocusOut={() => close(false)}
      class={`min-w-0 flex-row items-center gap-1 rounded-(--radius) border border-input bg-background pl-2.5 pr-1 focus-within:ring-2 focus-within:ring-ring ${isMobile ? "min-h-12 w-full" : "h-8 flex-1"}`}
    >
      <SearchInput
        testID="video-search-input"
        ref={(node) => { input = node; props.inputRef(node); }}
        value={props.value}
        onChange={({ value }) => { props.onChange(value); editing.set(true); }}
        onTouchStart={() => editing.set(true)}
        onCompositionChange={({ composing: active }) => composing.set(active)}
        onFocus={() => {
          inputFocused.set(true);
          if (!suppressFocus && (!keyword() || keyword() !== props.query)) editing.set(true);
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
          size={isMobile ? "iconSm" : "iconXs"}
          iconSize={14}
          label="清除视频搜索输入"
          testID="video-search-clear"
          onPress={() => { props.onClear(); editing.set(true); }}
        />
      </If>
      <IconButton
        icon="search"
        size={isMobile ? "iconSm" : "iconXs"}
        iconSize={16}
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
        history={keyword() ? undefined : videoSearchHistory}
        testID={keyword() ? "video-search-suggestions" : "video-search-history"}
        onFocusInput={() => input?.focus()}
        onClose={close}
        onSelect={submit}
      />
    </View>
  );
}
