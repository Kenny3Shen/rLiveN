import { Badge } from "../ui";
import { anchorFollowShortStatusLabel } from "./anchorFollowModel";

export function AnchorStatusBadge(props: { status: boolean | null; testID: string }) {
  return (
    <Badge
      testID={props.testID}
      label={anchorFollowShortStatusLabel(props.status)}
      tone={props.status === true ? "success" : props.status === false ? "secondary" : "outline"}
      class="pointer-events-none shrink-0"
      transparent
      pill
    />
  );
}
