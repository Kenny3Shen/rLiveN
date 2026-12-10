import type { JSX } from "nsh";
import { TitleBar } from "nsh/base";

/** The app's styled window title-bar row, while `TitleBar` owns dragging and insets. */
export function WindowTitleBar(props: {
  children?: JSX.Element;
  class?: string;
  testID?: string;
  accessibilityLabel?: string;
}) {
  return (
    <TitleBar
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      class={`shrink-0 border-b border-border-subtle bg-sidebar/95 ${props.class ?? ""}`}
    >
      {props.children}
    </TitleBar>
  );
}
