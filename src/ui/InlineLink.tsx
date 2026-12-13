import { Text, View } from "nsh";
import { Button, Link } from "nsh/base";
import { colorMotion } from "./motion";

const inlineClass = `max-w-full select-none rounded-sm align-text-bottom hover:bg-primary/10 active:bg-primary/15 focus-visible:ring-2 focus-visible:ring-ring ${colorMotion}`;
const labelClass = "select-none truncate text-primary underline underline-offset-2";

export function InlineAction(props: { label: string; accessibilityLabel: string; onPress: () => void }) {
  return (
    <View copyText={props.label}>
      <Button class={inlineClass} accessibilityLabel={props.accessibilityLabel} onPress={props.onPress}>
        <Text class={labelClass}>{props.label}</Text>
      </Button>
    </View>
  );
}

export function InlineLink(props: { url: string; label: string; testID?: string; onOpen?: (url: string) => void }) {
  return (
    <Link
      href={props.url}
      testID={props.testID}
      openWith={props.onOpen ? "app" : "system"}
      onOpen={({ href }) => props.onOpen?.(href)}
      accessibilityLabel={props.label}
      accessibilityHint="在浏览器中打开"
      class={inlineClass}
    >
      <Text class={labelClass}>{props.label}</Text>
    </Link>
  );
}
