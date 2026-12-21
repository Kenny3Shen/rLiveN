import type { JSX } from "nsh";
import { Text, View } from "nsh";
import { Badge, Button, TooltipHint } from "../ui";
import { SiteLogo } from "../ui/SiteLogo";
import { SettingsLabel, SettingsRow } from "./SettingsSectionFrame";
import { isMobile } from "../shell/device";

export type AccountRowStatus = {
  label: string;
  tone: "outline" | "secondary" | "danger";
};

export function AccountSettingsRow(props: {
  id: string;
  siteId: string;
  title: string;
  hint?: string;
  status: AccountRowStatus;
  appStatus?: AccountRowStatus;
  metadata?: string | null;
  level?: number | null;
  last?: boolean;
  control: JSX.Element;
  children?: JSX.Element;
}) {
  return (
    <SettingsRow
      testID={`${props.id}-row`}
      compact
      last={props.last}
      class="items-start py-3.5"
      title={
        <View class="min-w-0 gap-0.5">
          <View class={`min-h-7 min-w-0 flex-row items-center gap-2 ${isMobile ? "flex-wrap" : ""}`}>
            <View class="shrink-0 flex-row items-center gap-2">
              <SiteLogo siteId={props.siteId} />
              <SettingsLabel title={props.title} hint={props.hint} />
            </View>
            <View class="shrink-0" accessibilityLiveRegion="polite">
              <Badge
                pill
                testID={`${props.id}-status`}
                tone={props.status.tone}
                label={props.status.label}
              />
            </View>
            <If when={props.appStatus}>
              {(status) => (
                <View class="shrink-0" accessibilityLiveRegion="polite">
                  <Badge pill testID={`${props.id}-app-status`} tone={status().tone} label={status().label} />
                </View>
              )}
            </If>
            <If when={props.metadata}>
              {(metadata) => (
                <Text class="min-w-0 shrink truncate whitespace-nowrap text-sm leading-5 text-muted-foreground">
                  {metadata()}
                </Text>
              )}
            </If>
            <If when={props.level != null}>
              <Badge pill tone="secondary" class="shrink-0" label={`等级 ${props.level}`} />
            </If>
          </View>
          {props.children}
        </View>
      }
      control={<View class={`shrink-0 flex-row items-center gap-2 ${isMobile ? "w-full flex-wrap justify-end" : ""}`}>{props.control}</View>}
    />
  );
}

export function AccountSettingsAction(props: {
  label: string;
  testID: string;
  accessibilityLabel: string;
  hint?: string;
  variant?: "primary" | "secondary" | "danger";
  selected?: boolean;
  disabled?: boolean;
  loading?: boolean;
  onPress: () => void;
}) {
  const variant = () => props.variant ?? "secondary";
  const tone = () => variant() === "primary"
    ? "text-control-active-foreground"
    : variant() === "danger"
      ? "text-destructive"
      : "text-foreground";

  return (
    <Button
      size="compact"
      variant={variant() === "primary" ? "commit" : variant()}
      class={`rounded-[9.6px] ${isMobile ? "min-h-12" : ""} ${variant() === "secondary" ? "bg-background" : ""}`}
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityHint={props.hint}
      tooltip={props.hint ? <TooltipHint label={props.hint} /> : undefined}
      selected={props.selected}
      disabled={props.disabled}
      loading={props.loading}
      onPress={props.onPress}
    >
      <Text class={`${isMobile ? "text-base" : "text-[12.8px] leading-[19.2px]"} font-medium ${tone()}`}>{props.label}</Text>
    </Button>
  );
}
