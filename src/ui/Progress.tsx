import { Progress as BaseProgress } from "nsh/base";

export function Progress(props: { value: number; label: string }) {
  return (
    <BaseProgress
      value={props.value}
      accessibilityLabel={props.label}
      class="w-full"
      trackClass="h-1 w-full overflow-hidden rounded-full bg-muted"
      indicatorClass="h-full rounded-full bg-muted-foreground"
    />
  );
}
