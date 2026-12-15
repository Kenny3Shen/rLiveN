import { Image, Text, View } from "nsh";
import { createEmoteSource } from "../shared/emoteImage";

export function CommentEmote(props: { url: string; text: string; size: number; testID?: string }) {
  const source = createEmoteSource(() => props.url);

  return (
    <If when={source() !== null} else={<Text>{props.text}</Text>}>
      <View copyText={props.text} style={{ width: props.size, height: props.size, verticalAlign: "middle" }}>
        <If when={source()} else={
          <Text adjustsFontSizeToFit minimumFontScale={0.4} class="truncate text-xs">{props.text}</Text>
        }>
          {(value) => (
            <Image
              testID={props.testID}
              src={value()}
              role="image"
              accessibilityLabel={props.text}
              fadeDuration={0}
              class="size-full object-contain"
              onError={() => source.set(null)}
            />
          )}
        </If>
      </View>
    </If>
  );
}
