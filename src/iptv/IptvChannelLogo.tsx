import { Image, resource, signal, View } from "nsh";
import { ImageCache } from "rlive-native";
import { Icon } from "../ui";

type LogoSrc = {
  url: string;
  src: string;
};

type IptvChannelLogoProps = {
  url: () => string | null;
  class: string;
  iconSize: 14 | 20;
  imageClass: string;
};

function IptvChannelImage(
  props: Omit<IptvChannelLogoProps, "class" | "url"> & { url: () => string },
) {
  const failedUrl = signal<string | null>(null);
  const loaded = resource(
    () => props.url() || undefined,
    async (url): Promise<LogoSrc> => ({
      url,
      src: (await ImageCache.source(url).catch(() => null)) ?? url,
    }),
  );
  const source = () => {
    const url = props.url();
    const cached = loaded();
    return cached?.url === url ? cached.src : url;
  };

  return (
    <If
      when={failedUrl() !== props.url()}
      else={<Icon name="iptv" size={props.iconSize} tone="muted" />}
    >
      <Image
        src={source()}
        accessible={false}
        accessibilityElementsHidden
        class={props.imageClass}
        onError={() => failedUrl.set(props.url())}
      />
    </If>
  );
}

export function IptvChannelLogo(props: IptvChannelLogoProps) {
  return (
    <View class={props.class}>
      <If
        when={Boolean(props.url())}
        else={<Icon name="iptv" size={props.iconSize} tone="muted" />}
      >
        <IptvChannelImage
          url={() => props.url() ?? ""}
          iconSize={props.iconSize}
          imageClass={props.imageClass}
        />
      </If>
    </View>
  );
}
