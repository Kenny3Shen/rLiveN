import { cleanup, effect, linkedSignal, Overlay, platform, reduceMotion, Scroll, signal, split, Text, View, windowSize, type Bounds, type JSX, type ViewRef, type ViewStyle } from "nsh";
import { Menu, MenuItem, MenuSeparator, Popover, type MenuProps, type PopoverProps } from "nsh/base";
import { currentWindow } from "nsh/desktop";
import { isMobile } from "../shell/device";
import { Button } from "./Button";
import { Badge } from "./Badge";
import { Icon } from "./Icon";
import { IconButton } from "./IconButton";
import { Sheet } from "./Sheet";
import { backdropClass, grabberClass } from "./styles";
import { colorMotion, popupMotion } from "./motion";

const glassClass = "border border-media-controls-foreground/16 bg-media-popover-glass";
const glassStyle: ViewStyle = {
  backdropFilter: "blur(14px) saturate(140%)",
  boxShadow: [
    { x: 0, y: 8, blur: 32, color: "#00000066" },
    { x: 0, y: 1, blur: 0, color: "#ffffff1a", inset: true },
  ],
};

type MediaPopupProps = {
  radiusClass: string;
};

type PopupLifecycle = Pick<PopoverProps, "open" | "defaultOpen" | "onPosition" | "onOpen" | "onClose" | "onOpenChange">;

function createMediaPopup(props: MediaPopupProps & PopupLifecycle & { glass?: boolean }) {
  const hostWindow = currentWindow();
  const bounds = signal<Bounds | null>(null);
  const positioned = signal(false);
  const ownOpen = signal(props.defaultOpen ?? false);
  const open = () => props.open ?? ownOpen();
  const ready = () => open() && positioned();
  const glassVisible = linkedSignal(() => ready() && reduceMotion());
  const fitsWindow = () => {
    if (!platform.desktop || props.glass === false) return false;
    const frame = bounds();
    if (!frame) return false;
    const { width, height } = hostWindow.state()?.contentBounds.size ?? windowSize();
    return frame.origin.x >= 0 && frame.origin.y >= 0
      && frame.origin.x + frame.size.width <= width
      && frame.origin.y + frame.size.height <= height;
  };

  effect(() => {
    if (!ready() || reduceMotion()) return;
    const frame = requestAnimationFrame(() => glassVisible.set(true));
    return () => cancelAnimationFrame(frame);
  });

  const popupClass = (layout: string | null | undefined) =>
    `${layout ?? ""} ${props.radiusClass} border text-media-controls-foreground ${fitsWindow() ? "border-transparent bg-transparent" : "border-media-controls-foreground/16 bg-media-popover shadow-lg"} ${popupMotion}`;

  const popupStartingClass = (layout: string | null | undefined) =>
    `${reduceMotion() ? "" : "opacity-0"} ${layout ?? ""}`.trim() || undefined;

  const popupEndingClass = (layout: string | null | undefined) =>
    `${reduceMotion() ? "" : "opacity-0"} ${layout ?? ""}`.trim() || undefined;

  const onPosition: NonNullable<PopoverProps["onPosition"]> = (event) => {
    bounds.set(event.bounds);
    positioned.set(true);
    props.onPosition?.(event);
  };

  const onOpen = () => {
    ownOpen.set(true);
    props.onOpen?.();
  };

  const onOpenChange: NonNullable<PopoverProps["onOpenChange"]> = (event) => {
    ownOpen.set(event.open);
    props.onOpenChange?.(event);
  };

  const onClose = () => {
    ownOpen.set(false);
    bounds.set(null);
    positioned.set(false);
    props.onClose?.();
  };

  const Glass = () => (
    <Overlay
      class={`${props.radiusClass} ${glassClass} ${popupMotion} ${glassVisible() ? "opacity-100" : "opacity-0"}`}
      style={{
        ...glassStyle,
        display: fitsWindow() ? "flex" : "none",
        top: bounds()?.origin.y ?? 0,
        left: bounds()?.origin.x ?? 0,
        width: bounds()?.size.width ?? 0,
        height: bounds()?.size.height ?? 0,
        pointerEvents: "none",
      }}
      accessibilityElementsHidden
    />
  );

  return { popupClass, popupStartingClass, popupEndingClass, onPosition, onOpen, onOpenChange, onClose, Glass };
}

export function MediaPopover(props: PopoverProps & MediaPopupProps & { glass?: boolean }) {
  const [surface, native] = split(props, [
    "radiusClass", "popupClass", "popupStartingClass", "popupEndingClass", "glass",
    "open", "defaultOpen", "onPosition", "onOpen", "onOpenChange", "onClose",
  ]);
  const {
    Glass, popupClass, popupStartingClass, popupEndingClass,
    onPosition, onOpen, onOpenChange, onClose,
  } = createMediaPopup(surface);
  return (
    <>
      <Glass />
      <Popover
        {...native}
        open={surface.open}
        defaultOpen={surface.defaultOpen}
        popupClass={popupClass(surface.popupClass)}
        popupStartingClass={popupStartingClass(surface.popupStartingClass)}
        popupEndingClass={popupEndingClass(surface.popupEndingClass)}
        onPosition={onPosition}
        onOpen={onOpen}
        onOpenChange={onOpenChange}
        onClose={onClose}
      />
    </>
  );
}

const mediaSheetClass = "rounded-t-2xl bg-media-popover text-media-controls-foreground pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]";

export function MediaPanel(props: {
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClose?: () => void;
  trigger: (onPress?: () => void) => JSX.Element;
  placement: "top" | "bottom";
  popupClass: string;
  margin?: number;
  children?: JSX.Element;
}) {
  if (isMobile) {
    return (
      <>
        {props.trigger(() => props.onOpenChange(true))}
        <Sheet
          open={props.open}
          onOpenChange={({ open }) => props.onOpenChange(open)}
          onClose={props.onClose}
          accessibilityLabel={props.title}
          closeOnSwipe
          popupClass={mediaSheetClass}
        >
          <View class="shrink-0 flex-row items-center justify-between px-4">
            <Text role="header" class="text-lg font-semibold text-media-controls-foreground">{props.title}</Text>
            <IconButton icon="x" size="media" label={`关闭${props.title}`} onPress={() => props.onOpenChange(false)} />
          </View>
          <Scroll class="min-h-0 shrink" contentClass="px-4 pb-4">
            {props.children}
          </Scroll>
        </Sheet>
      </>
    );
  }
  return (
    <MediaPopover
      open={props.open}
      onOpenChange={({ open }) => props.onOpenChange(open)}
      onClose={props.onClose}
      placement={props.placement}
      align="end"
      offset={6}
      margin={props.margin ?? 8}
      radiusClass="rounded-xl"
      popupClass={props.popupClass}
      trigger={props.trigger()}
    >
      {props.children}
    </MediaPopover>
  );
}

export function MediaMenu(props: MenuProps & MediaPopupProps & { glass?: boolean }) {
  if (isMobile) {
    const [, native] = split(props, ["radiusClass", "popupClass", "glass"]);
    return (
      <Menu
        {...native}
        presentation="sheet"
        popupClass={mediaSheetClass}
        backdropClass={backdropClass}
        grabber
        grabberClass={grabberClass}
      />
    );
  }
  const [surface, native] = split(props, [
    "radiusClass", "popupClass", "popupStartingClass", "popupEndingClass", "glass",
    "open", "defaultOpen", "onPosition", "onOpen", "onOpenChange", "onClose",
  ]);
  const {
    Glass, popupClass, popupStartingClass, popupEndingClass,
    onPosition, onOpen, onOpenChange, onClose,
  } = createMediaPopup(surface);
  return (
    <>
      <Glass />
      <Menu
        {...native}
        open={surface.open}
        defaultOpen={surface.defaultOpen}
        popupClass={popupClass(surface.popupClass)}
        popupStartingClass={popupStartingClass(surface.popupStartingClass)}
        popupEndingClass={popupEndingClass(surface.popupEndingClass)}
        onPosition={onPosition}
        onOpen={onOpen}
        onOpenChange={onOpenChange}
        onClose={onClose}
      />
    </>
  );
}

type HoverDisabled = boolean | (() => boolean);
type HoverEvents = { onMouseEnter: () => void; onMouseLeave: () => void };

function hoverDisabled(disabled: HoverDisabled | undefined): boolean {
  return typeof disabled === "function" ? disabled() : disabled === true;
}

export function MediaHoverMenu(props: Omit<MenuProps, "trigger"> & MediaPopupProps & {
  trigger: (events: HoverEvents) => JSX.Element;
  disabled?: HoverDisabled;
  glass?: boolean;
}) {
  const [own, native] = split(props, ["trigger", "children", "onOpenChange", "popupClass", "disabled", "open"]);
  const localOpen = signal(false);
  const open = () => own.open ?? localOpen();
  let timer: ReturnType<typeof setTimeout> | undefined;
  function cancelTimer() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }
  function change(next: boolean) {
    cancelTimer();
    if (next && hoverDisabled(own.disabled)) return;
    if (own.open == null) localOpen.set(next);
    own.onOpenChange?.({ open: next, reason: "hover" });
  }
  function schedule(next: boolean) {
    if (isMobile) return;
    cancelTimer();
    if (next && hoverDisabled(own.disabled)) return;
    timer = setTimeout(() => change(next), next ? 150 : 250);
  }
  effect(() => {
    if (!hoverDisabled(own.disabled)) return;
    cancelTimer();
    if (open()) change(false);
  });
  cleanup(() => {
    cancelTimer();
    if (open()) own.onOpenChange?.({ open: false, reason: "cancel" });
  });
  return (
    <MediaMenu
      {...native}
      open={open()}
      popupClass={own.popupClass}
      onOpenChange={(event) => {
        cancelTimer();
        if (event.open && hoverDisabled(own.disabled)) {
          change(false);
          return;
        }
        if (own.open == null) localOpen.set(event.open);
        own.onOpenChange?.(event);
      }}
      trigger={own.trigger({ onMouseEnter: () => schedule(true), onMouseLeave: () => schedule(false) })}
    >
      <View onMouseEnter={cancelTimer} onMouseLeave={() => schedule(false)}>
        {own.children}
      </View>
    </MediaMenu>
  );
}

export function MediaHoverPopover(props: Omit<PopoverProps, "trigger"> & MediaPopupProps & {
  trigger: (events: HoverEvents) => JSX.Element;
  disabled?: HoverDisabled;
  glass?: boolean;
  keepOpen?: boolean;
}) {
  const [own, native] = split(props, ["trigger", "children", "onOpenChange", "popupClass", "disabled", "open", "keepOpen"]);
  const localOpen = signal(false);
  const open = () => own.open ?? localOpen();
  let timer: ReturnType<typeof setTimeout> | undefined;
  function cancelTimer() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }
  function change(next: boolean) {
    cancelTimer();
    if (next && hoverDisabled(own.disabled)) return;
    if (own.open == null) localOpen.set(next);
    own.onOpenChange?.({ open: next, reason: "hover" });
  }
  function schedule(next: boolean) {
    cancelTimer();
    if (next ? hoverDisabled(own.disabled) : own.keepOpen) return;
    timer = setTimeout(() => {
      if (next || !own.keepOpen) change(next);
    }, next ? 150 : 250);
  }
  effect(() => {
    if (own.keepOpen) cancelTimer();
  });
  effect(() => {
    if (!hoverDisabled(own.disabled)) return;
    cancelTimer();
    if (open()) change(false);
  });
  cleanup(() => {
    cancelTimer();
    if (open()) own.onOpenChange?.({ open: false, reason: "cancel" });
  });
  return (
    <MediaPopover
      {...native}
      open={open()}
      popupClass={own.popupClass}
      onOpenChange={(event) => {
        cancelTimer();
        if (event.open && hoverDisabled(own.disabled)) {
          change(false);
          return;
        }
        if (own.open == null) localOpen.set(event.open);
        own.onOpenChange?.(event);
      }}
      trigger={own.trigger({ onMouseEnter: () => schedule(true), onMouseLeave: () => schedule(false) })}
    >
      <View onMouseEnter={cancelTimer} onMouseLeave={() => schedule(false)}>
        {own.children}
      </View>
    </MediaPopover>
  );
}

export function MediaPopoverOption(props: {
  label: string;
  checked?: boolean;
  testID?: string;
  viewRef?: (node: ViewRef | null) => void;
  onSelect: () => void;
}) {
  return (
    <Button variant="media" size="sm" class="justify-start px-2.5 selected:bg-media-control-hover"
      accessibilityLabel={props.label} testID={props.testID} viewRef={props.viewRef}
      selected={props.checked} onPress={props.onSelect}>
      <Text class="min-w-0 flex-1 text-sm text-media-controls-foreground">{props.label}</Text>
      <If when={props.checked}><Icon name="check" size={14} tone="media" /></If>
    </Button>
  );
}

/** 媒体菜单的分组标题，与紧凑播放设置共用内容边界。 */
export function MediaMenuHeading(props: { label: string; testID?: string }) {
  return <Text testID={props.testID} role="header" class="px-2.5 py-1 text-xs text-media-controls-foreground/70">{props.label}</Text>;
}

/** 媒体菜单组间的分隔线。 */
export function MediaMenuSeparator() {
  return <MenuSeparator class="my-1 h-px bg-media-controls-foreground/15" />;
}

export function MediaMenuOption(props: {
  label: string;
  badge?: string;
  accessibilityLabel?: string;
  /** compact 沿用直播播放设置的 28px 行与标签字重；默认保留字幕菜单尺寸。 */
  size?: "default" | "compact";
  /** tile 用于等宽多列选项，收紧内距以保留标签和选中标记。 */
  layout?: "row" | "tile";
  checked?: boolean;
  toggle?: boolean;
  submenu?: boolean;
  disabled?: boolean;
  testID?: string;
  onSelect?: () => void;
}) {
  return (
    <MenuItem
      role={props.checked === undefined ? "menuitem" : props.toggle ? "menuitemcheckbox" : "menuitemradio"}
      checked={props.checked}
      disabled={props.disabled}
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      onSelect={props.onSelect}
      class={`${platform.desktop ? (props.size === "compact" ? "h-7" : "min-h-8") : "min-h-12"} flex-row items-center ${props.layout === "tile" ? "min-w-0 gap-1 px-1.5" : "gap-2 px-2.5"} rounded-lg checked:bg-media-control-hover hover:bg-media-control-hover focus:bg-media-control-hover active:bg-media-control-hover focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 ${colorMotion}`}
    >
      <Text class={`min-w-0 flex-1 text-sm text-media-controls-foreground ${props.size === "compact" ? "truncate font-medium" : ""}`}>{props.label}</Text>
      <If when={props.badge}>
        <View class="shrink-0 flex-row items-center gap-2" accessibilityElementsHidden>
          <Badge label={props.badge!} tone="media" class="w-20 shrink-0 items-center" />
          <View class="w-3.5 items-center">
            <If when={props.checked}><Icon name="check" size={14} tone="media" /></If>
          </View>
        </View>
      </If>
      <If when={!props.badge && props.checked}><Icon name="check" size={14} tone="media" /></If>
      <If when={props.submenu}><Icon name="chevron-right" size={14} tone="media" /></If>
    </MenuItem>
  );
}
