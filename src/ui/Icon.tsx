import { computed, createAnimatedValue, effect, Image, reduceMotion, token, View } from "nsh";
import { motionDuration, motionScale } from "./motion";
import activityIcon from "./icons/activity.svg";
import appWindowIcon from "./icons/app-window.svg";
import minusIcon from "./icons/minus.svg";
import arrowLeftIcon from "./icons/arrow-left.svg";
import arrowDownToLineIcon from "./icons/arrow-down-to-line.svg";
import banIcon from "./icons/ban.svg";
import calendarDaysIcon from "./icons/calendar-days.svg";
import cassetteTapeIcon from "./icons/cassette-tape.svg";
import captionsIcon from "./icons/captions.svg";
import captionsOffIcon from "./icons/captions-off.svg";
import checkIcon from "./icons/check.svg";
import chevronDownIcon from "./icons/chevron-down.svg";
import chevronUpIcon from "./icons/chevron-up.svg";
import chevronLeftIcon from "./icons/chevron-left.svg";
import chevronRightIcon from "./icons/chevron-right.svg";
import circleAlertIcon from "./icons/circle-alert.svg";
import circlePlayIcon from "./icons/circle-play.svg";
import circleDotIcon from "./icons/circle-dot.svg";
import clock3Icon from "./icons/clock-3.svg";
import clipboardCheckIcon from "./icons/clipboard-check.svg";
import clipboardCopyIcon from "./icons/clipboard-copy.svg";
import copyIcon from "./icons/copy.svg";
import databaseIcon from "./icons/database.svg";
import downloadIcon from "./icons/download.svg";
import ellipsisIcon from "./icons/ellipsis.svg";
import expandIcon from "./icons/expand.svg";
import externalLinkIcon from "./icons/external-link.svg";
import eyeIcon from "./icons/eye.svg";
import eyeOffIcon from "./icons/eye-off.svg";
import flameIcon from "./icons/flame.svg";
import flameFilledIcon from "./icons/flame-filled.svg";
import folderCogIcon from "./icons/folder-cog.svg";
import followIcon from "./icons/follow.svg";
import folderOpenIcon from "./icons/folder-open.svg";
import gaugeIcon from "./icons/gauge.svg";
import hashIcon from "./icons/hash.svg";
import headphonesIcon from "./icons/headphones.svg";
import heartFilledIcon from "./icons/heart-filled.svg";
import historyIcon from "./icons/history.svg";
import homeIcon from "./icons/home.svg";
import inboxIcon from "./icons/inbox.svg";
import infoIcon from "./icons/info.svg";
import iptvIcon from "./icons/iptv.svg";
import layoutGridIcon from "./icons/layout-grid.svg";
import layers3Icon from "./icons/layers-3.svg";
import listFilterIcon from "./icons/list-filter.svg";
import listVideoIcon from "./icons/list-video.svg";
import liveIcon from "./icons/live.svg";
import link2Icon from "./icons/link-2.svg";
import lockIcon from "./icons/lock.svg";
import lockOpenIcon from "./icons/lock-open.svg";
import loaderCircleIcon from "./icons/loader-circle.svg";
import maximize2Icon from "./icons/maximize-2.svg";
import mediaSettingsIcon from "./icons/media-settings.svg";
import messageCircleIcon from "./icons/message-circle.svg";
import messageSquareOffIcon from "./icons/message-square-off.svg";
import messageSquarePlusIcon from "./icons/message-square-plus.svg";
import messageSquareTextIcon from "./icons/message-square-text.svg";
import minimize2Icon from "./icons/minimize-2.svg";
import monitorPlayIcon from "./icons/monitor-play.svg";
import moonIcon from "./icons/moon.svg";
import networkIcon from "./icons/network.svg";
import qrCodeIcon from "./icons/qr-code.svg";
import paletteIcon from "./icons/palette.svg";
import panelRightCloseIcon from "./icons/panel-right-close.svg";
import panelRightOpenIcon from "./icons/panel-right-open.svg";
import panelsIcon from "./icons/panels.svg";
import pauseIcon from "./icons/pause.svg";
import pencilIcon from "./icons/pencil.svg";
import playIcon from "./icons/play.svg";
import plusIcon from "./icons/plus.svg";
import radioIcon from "./icons/radio.svg";
import refreshCwIcon from "./icons/refresh-cw.svg";
import repeatOneIcon from "./icons/repeat-1.svg";
import scrollTextIcon from "./icons/scroll-text.svg";
import searchIcon from "./icons/search.svg";
import searchXIcon from "./icons/search-x.svg";
import sendHorizontalIcon from "./icons/send-horizontal.svg";
import settingsIcon from "./icons/settings.svg";
import shieldAlertIcon from "./icons/shield-alert.svg";
import share2Icon from "./icons/share-2.svg";
import shrinkIcon from "./icons/shrink.svg";
import smilePlusIcon from "./icons/smile-plus.svg";
import smartphoneIcon from "./icons/smartphone.svg";
import squareIcon from "./icons/square.svg";
import starIcon from "./icons/star.svg";
import starFilledIcon from "./icons/star-filled.svg";
import sunIcon from "./icons/sun.svg";
import timerIcon from "./icons/timer.svg";
import trashIcon from "./icons/trash.svg";
import uploadIcon from "./icons/upload.svg";
import userRoundIcon from "./icons/user-round.svg";
import usersIcon from "./icons/users.svg";
import videoCameraIcon from "./icons/video-camera.svg";
import videoOffIcon from "./icons/video-off.svg";
import videoIcon from "./icons/video.svg";
import volume2Icon from "./icons/volume-2.svg";
import volumeXIcon from "./icons/volume-x.svg";
import xIcon from "./icons/x.svg";
import { iconToneColor, type IconTone } from "./tokens";

const sources = {
  minus: minusIcon,
  activity: activityIcon,
  "app-window": appWindowIcon,
  "arrow-left": arrowLeftIcon,
  "arrow-down-to-line": arrowDownToLineIcon,
  ban: banIcon,
  "calendar-days": calendarDaysIcon,
  captions: captionsIcon,
  "captions-off": captionsOffIcon,
  "cassette-tape": cassetteTapeIcon,
  check: checkIcon,
  "chevron-down": chevronDownIcon,
  "chevron-up": chevronUpIcon,
  "chevron-left": chevronLeftIcon,
  "chevron-right": chevronRightIcon,
  "circle-alert": circleAlertIcon,
  "circle-dot": circleDotIcon,
  "circle-play": circlePlayIcon,
  "clipboard-check": clipboardCheckIcon,
  "clipboard-copy": clipboardCopyIcon,
  "clock-3": clock3Icon,
  copy: copyIcon,
  database: databaseIcon,
  download: downloadIcon,
  ellipsis: ellipsisIcon,
  expand: expandIcon,
  "external-link": externalLinkIcon,
  eye: eyeIcon,
  "eye-off": eyeOffIcon,
  flame: flameIcon,
  "flame-filled": flameFilledIcon,
  follow: followIcon,
  "folder-cog": folderCogIcon,
  "folder-open": folderOpenIcon,
  gauge: gaugeIcon,
  hash: hashIcon,
  headphones: headphonesIcon,
  "heart-filled": heartFilledIcon,
  history: historyIcon,
  home: homeIcon,
  inbox: inboxIcon,
  info: infoIcon,
  iptv: iptvIcon,
  "layout-grid": layoutGridIcon,
  "layers-3": layers3Icon,
  "list-filter": listFilterIcon,
  "list-video": listVideoIcon,
  live: liveIcon,
  "link-2": link2Icon,
  lock: lockIcon,
  "lock-open": lockOpenIcon,
  "loader-circle": loaderCircleIcon,
  "maximize-2": maximize2Icon,
  "media-settings": mediaSettingsIcon,
  "message-circle": messageCircleIcon,
  "message-square-off": messageSquareOffIcon,
  "message-square-plus": messageSquarePlusIcon,
  "message-square-text": messageSquareTextIcon,
  "minimize-2": minimize2Icon,
  "monitor-play": monitorPlayIcon,
  moon: moonIcon,
  network: networkIcon,
  "qr-code": qrCodeIcon,
  palette: paletteIcon,
  "panel-right-close": panelRightCloseIcon,
  "panel-right-open": panelRightOpenIcon,
  panels: panelsIcon,
  pause: pauseIcon,
  pencil: pencilIcon,
  play: playIcon,
  plus: plusIcon,
  radio: radioIcon,
  "refresh-cw": refreshCwIcon,
  "repeat-1": repeatOneIcon,
  "scroll-text": scrollTextIcon,
  search: searchIcon,
  "search-x": searchXIcon,
  "send-horizontal": sendHorizontalIcon,
  settings: settingsIcon,
  "shield-alert": shieldAlertIcon,
  "share-2": share2Icon,
  shrink: shrinkIcon,
  "smile-plus": smilePlusIcon,
  smartphone: smartphoneIcon,
  square: squareIcon,
  star: starIcon,
  "star-filled": starFilledIcon,
  sun: sunIcon,
  timer: timerIcon,
  trash: trashIcon,
  upload: uploadIcon,
  "user-round": userRoundIcon,
  users: usersIcon,
  "video-camera": videoCameraIcon,
  "video-off": videoOffIcon,
  video: videoIcon,
  "volume-2": volume2Icon,
  "volume-x": volumeXIcon,
  x: xIcon,
} as const;

export type IconName = keyof typeof sources;
export type IconSize = 12 | 14 | 14.4 | 15 | 16 | 18 | 20 | 24 | 32 | 32.4;

const settingsIconToneTokens = {
  "settings-home": "settings-home",
  "settings-appearance": "settings-appearance",
  "settings-playback": "settings-playback",
  "settings-platform": "settings-platform",
  "settings-network": "settings-network",
  "settings-recording": "settings-recording",
  "settings-account": "settings-account",
  "settings-data": "settings-data",
  "settings-history": "settings-history",
  "settings-about": "settings-about",
} as const;

export type SettingsIconTone = keyof typeof settingsIconToneTokens;
export type IconToneName = IconTone | SettingsIconTone;

function iconColor(tone: IconToneName) {
  if (tone in settingsIconToneTokens) {
    return token(settingsIconToneTokens[tone as SettingsIconTone]);
  }
  return iconToneColor(tone as IconTone);
}

type IconProps = {
  name: IconName;
  size?: IconSize;
  tone?: IconToneName;
  class?: string;
  testID?: string;
};

export function Icon(props: IconProps) {
  const size = () => props.size ?? 20;
  return (
    <Image
      src={sources[props.name]}
      accessible={false}
      accessibilityElementsHidden
      testID={props.testID}
      class={props.class}
      style={{
        width: size(),
        height: size(),
        flexShrink: 0,
        objectFit: "contain",
        tintColor: iconColor(props.tone ?? "muted"),
      }}
    />
  );
}

export function SwapIcon(props: IconProps) {
  type Layers = { first: IconName; second: IconName | null; target: number };
  const layers = computed<Layers>((previous: Layers | undefined) => {
    const next = props.name;
    if (!previous) return { first: next, second: null, target: 0 };
    if (next === (previous.target ? previous.second : previous.first)) return previous;
    return previous.target
      ? { first: next, second: previous.second, target: 0 }
      : { first: previous.first, second: next, target: 1 };
  });
  const progress = createAnimatedValue(0);
  const inverse = progress.mul(-1).add(1);
  const firstScale = progress.interpolate({ inputRange: [0, 1], outputRange: [1, motionScale.glyph] });
  const secondScale = progress.interpolate({ inputRange: [0, 1], outputRange: [motionScale.glyph, 1] });
  let current = 0;

  effect(() => {
    const { target } = layers();
    if (reduceMotion()) progress.set(target);
    else if (current !== target) void progress.timing(target, { duration: motionDuration.base, easing: "easeInOut" });
    current = target;
  });

  return (
    <View class="relative shrink-0" accessibilityElementsHidden style={{ pointerEvents: "none" }}>
      <View style={{ opacity: inverse, scale: firstScale }}>
        <Icon name={layers().first} size={props.size} tone={props.tone} class={props.class} />
      </View>
      <If when={layers().second}>
        {(name) => (
          <View class="absolute inset-0" style={{ opacity: progress, scale: secondScale }}>
            <Icon name={name()} size={props.size} tone={props.tone} class={props.class} />
          </View>
        )}
      </If>
    </View>
  );
}
