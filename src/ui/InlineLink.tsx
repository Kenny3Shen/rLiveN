import { Text } from "nsh";
import { Link } from "nsh/base";
import { colorMotion } from "./motion";

export function InlineLink(props: { url: string; label: string; testID?: string; onOpen?: (url: string) => void }) {
  return (
    <Link
      href={props.url}
      testID={props.testID}
      openWith={props.onOpen ? "app" : "system"}
      onOpen={({ href }) => props.onOpen?.(href)}
      accessibilityLabel={props.label}
      accessibilityHint="在浏览器中打开"
      class={`max-w-full select-none rounded-sm align-text-bottom hover:bg-primary/10 active:bg-primary/15 focus-visible:ring-2 focus-visible:ring-ring ${colorMotion}`}
    >
      <Text class="select-none truncate text-primary underline underline-offset-2">{props.label}</Text>
    </Link>
  );
}
