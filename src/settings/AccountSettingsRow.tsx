import type { JSX } from "nsh";
import { fontScale, safeArea, Text, View, windowSize } from "nsh";
import { Badge, Button, Icon, TooltipHint } from "../ui";
import { SiteLogo } from "../ui/SiteLogo";
import { SettingsLabel, SettingsRow } from "./SettingsSectionFrame";
import { isMobile } from "../shell/device";

export type AccountRowStatus = {
  label: string;
  tone: "outline" | "secondary" | "danger";
};

function AccountStatus(props: { testID: string; status: AccountRowStatus }) {
  const tone = () => {
    if (!isMobile) return props.status.tone;
    if (props.status.tone === "secondary") return "success";
    return props.status.tone === "outline" ? "muted" : "danger";
  };
  return (
    <View class={isMobile ? "max-w-full" : "shrink-0"} accessibilityLiveRegion="polite">
      <Badge pill={!isMobile} testID={props.testID} tone={tone()} label={props.status.label} />
    </View>
  );
}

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
  const singleColumn = () => windowSize().width - safeArea().left - safeArea().right < 304 * fontScale();
  return (
    <SettingsRow
      testID={`${props.id}-row`}
      compact={!isMobile}
      last={props.last}
      class={isMobile ? "flex-col items-stretch gap-2 py-3" : "items-start py-3"}
      title={
        <View class={isMobile ? "min-w-0 gap-1" : "min-w-0 gap-0.5"}>
          <View class={`min-h-7 min-w-0 flex-row items-center gap-2 ${isMobile ? "flex-wrap justify-between" : ""}`}>
            <View class="shrink-0 flex-row items-center gap-2">
              <SiteLogo siteId={props.siteId} className={isMobile ? "size-6" : undefined} />
              <SettingsLabel title={props.title} hint={props.hint} />
            </View>
            <View class={isMobile ? "max-w-full flex-row flex-wrap items-center gap-1" : "shrink-0 flex-row items-center gap-2"}>
              <AccountStatus testID={`${props.id}-status`} status={props.status} />
              <If when={props.appStatus}>
                {(status) => <AccountStatus testID={`${props.id}-app-status`} status={status()} />}
              </If>
            </View>
            <If when={props.metadata || props.level != null}>
              <View class={`min-w-0 shrink flex-row items-center gap-2 ${isMobile ? "w-full ps-8" : ""}`}>
                <If when={props.metadata}>
                  {(metadata) => (
                    <Text class="min-w-0 shrink truncate whitespace-nowrap text-sm leading-5 text-muted-foreground">
                      {metadata()}
                    </Text>
                  )}
                </If>
                <If when={props.level != null}>
                  <Badge pill={!isMobile} tone="secondary" class="shrink-0" label={`等级 ${props.level}`} />
                </If>
              </View>
            </If>
          </View>
          {props.children}
        </View>
      }
      control={
        <View class={isMobile
          ? `w-full gap-2 ${singleColumn() ? "flex-col" : "flex-row flex-wrap"}`
          : "shrink-0 flex-row items-center gap-1.5"}>
          {props.control}
        </View>
      }
    />
  );
}

export function AccountSettingsAction(props: {
  label: string;
  testID: string;
  accessibilityLabel: string;
  hint?: string;
  variant?: "scan" | "primary" | "secondary" | "danger";
  selected?: boolean;
  disabled?: boolean;
  loading?: boolean;
  onPress: () => void;
}) {
  const variant = () => {
    if (props.variant === "scan") return isMobile ? "tinted" : "secondary";
    return props.variant === "primary" ? "commit" : props.variant ?? "secondary";
  };
  const tone = () => {
    if (variant() === "commit") return "text-control-active-foreground";
    if (variant() === "tinted") return "text-selection-foreground";
    return variant() === "danger" ? "text-destructive" : "text-foreground";
  };

  return (
    <Button
      size={isMobile ? "touch" : "compact"}
      variant={variant()}
      class={isMobile ? "grow basis-2/5 px-2" : `rounded-[9.6px] ${variant() === "secondary" ? "bg-background" : ""}`}
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityHint={props.hint}
      tooltip={!isMobile && props.hint ? <TooltipHint label={props.hint} /> : undefined}
      selected={props.selected}
      disabled={props.disabled}
      loading={props.loading}
      onPress={props.onPress}
    >
      <If when={isMobile && props.variant === "scan"}>
        <Icon name="qr-code" size={16} tone="selection-foreground" />
      </If>
      <Text class={`font-medium ${isMobile ? "min-w-0 shrink text-center text-base leading-6" : "text-[12.8px] leading-[19.2px]"} ${tone()}`}>
        {props.label}
      </Text>
    </Button>
  );
}
