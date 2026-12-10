import { Image, View } from "nsh";
import acfun from "../../assets/site-logos/acfun.svg";
import bilibili from "../../assets/site-logos/bilibili.svg";
import douyinColors from "../../assets/site-logos/douyin-colors.svg";
import douyinForeground from "../../assets/site-logos/douyin-foreground.svg";
import douyu from "../../assets/site-logos/douyu.svg";
import huya from "../../assets/site-logos/huya.svg";
import twitch from "../../assets/site-logos/twitch.svg";
import unknownPlus from "../../assets/site-logos/unknown-plus.svg";
import unknownShape from "../../assets/site-logos/unknown-shape.svg";
import youtube from "../../assets/site-logos/youtube.svg";
import { iconToneColor, type IconTone } from "./tokens";

type SiteLogoAsset = typeof bilibili;
type SiteLogoLayer = {
  src: SiteLogoAsset;
  paint: "original" | "currentColor";
};

const SITE_LOGOS: Record<string, readonly SiteLogoLayer[]> = {
  acfun: [{ src: acfun, paint: "original" }],
  bilibili: [{ src: bilibili, paint: "original" }],
  douyin: [
    { src: douyinColors, paint: "original" },
    { src: douyinForeground, paint: "currentColor" },
  ],
  douyu: [{ src: douyu, paint: "original" }],
  huya: [{ src: huya, paint: "original" }],
  twitch: [{ src: twitch, paint: "original" }],
  youtube: [{ src: youtube, paint: "original" }],
};

const UNKNOWN_SITE_LOGO: readonly SiteLogoLayer[] = [
  { src: unknownShape, paint: "currentColor" },
  { src: unknownPlus, paint: "original" },
];

function siteLogoLayers(siteId: string): readonly SiteLogoLayer[] {
  return SITE_LOGOS[siteId] ?? UNKNOWN_SITE_LOGO;
}

export function SiteLogo(props: { siteId: string; className?: string; tone?: IconTone }) {
  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      class={`relative flex size-5 shrink-0 ${props.className ?? ""}`}
    >
      <Each of={siteLogoLayers(props.siteId)} key={(layer) => layer.src.url}>
        {(layer) => (
          <Image
            src={layer().src}
            accessible={false}
            accessibilityElementsHidden
            class="absolute inset-0 size-full object-contain"
            style={
              layer().paint === "currentColor"
                ? { tintColor: iconToneColor(props.tone ?? "foreground") }
                : undefined
            }
          />
        )}
      </Each>
    </View>
  );
}
