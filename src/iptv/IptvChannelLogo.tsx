import { Image, resource, signal, View } from "nsh";
import { ImageCache } from "rlive-native";
import { Icon } from "../ui";

type LogoSrc = {
  url: string;
  src: string;
};

export function IptvChannelLogo(props: {
  url: () => string | null;
  class: string;
  iconSize: 14 | 20;
  imageClass: string;
}) {
  const failedUrl = signal<string | null>(null);
  const loaded = resource(
    () => props.url() ?? undefined,
    async (url): Promise<LogoSrc> => ({
      url,
      src: (await ImageCache.source(url).catch(() => null)) ?? url,
    }),
  );
  const source = () => {
    const url = props.url();
    if (!url) return null;
    const cached = loaded();
    return cached?.url === url ? cached.src : url;
  };

  return (
    <View class={props.class}>
      <If
        when={source() !== null && failedUrl() !== props.url()}
        else={<Icon name="iptv" size={props.iconSize} tone="muted" />}
      >
        <Image
          src={source() ?? ""}
          accessible={false}
          accessibilityElementsHidden
          class={props.imageClass}
          onError={() => failedUrl.set(props.url())}
        />
      </If>
    </View>
  );
}
