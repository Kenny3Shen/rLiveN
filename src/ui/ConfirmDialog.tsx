import { Scroll, Text, View } from "nsh";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { Icon, type IconName } from "./Icon";

export type ConfirmDialogProps = {
  open: boolean;
  title: string;
  description: string;
  icon: IconName;
  confirmLabel: string;
  busy?: boolean;
  error?: string | null;
  testID: string;
  cancelTestID?: string;
  confirmTestID?: string;
  onCancel: () => void;
  onConfirm: () => void;
};

export function ConfirmDialog(props: ConfirmDialogProps) {
  return (
    <Dialog
      open={props.open}
      testID={props.testID}
      role="alertdialog"
      accessibilityLabel={props.title}
      accessibilityDescription={props.description}
      class="m-auto max-h-[90%] w-[416px] max-w-[92%] overflow-hidden rounded-(--radius-card)"
      closeOnBackdropPress={false}
      closeOnEscape={!props.busy}
      closeOnSwipe={!props.busy}
      onOpenChange={({ open }) => { if (!open && !props.busy) props.onCancel(); }}
    >
      <Scroll class="min-h-0 shrink" contentClass="flex-row items-start gap-3 p-4">
        <View class="size-10 shrink-0 items-center justify-center rounded-lg bg-muted">
          <Icon name={props.icon} size={20} tone="foreground" />
        </View>
        <View class="min-w-0 flex-1 gap-1.5">
          <Text role="header" accessibilityLevel={2} class="text-base font-semibold leading-6 text-popover-foreground">
            {props.title}
          </Text>
          <Text class="text-sm leading-5 text-muted-foreground">{props.description}</Text>
          <If when={props.error}>
            {(message) => <Text role="alert" class="text-sm leading-5 text-destructive">{message()}</Text>}
          </If>
        </View>
      </Scroll>
      <View class="shrink-0 flex-row flex-wrap justify-end gap-2 border-t border-border bg-muted/50 px-4 py-3">
        <Button
          label="取消"
          size="sm"
          class="min-w-20"
          testID={props.cancelTestID ?? `${props.testID}-cancel`}
          disabled={props.busy}
          onPress={props.onCancel}
        />
        <Button
          label={props.confirmLabel}
          size="sm"
          class="min-w-20"
          variant="danger"
          testID={props.confirmTestID ?? `${props.testID}-confirm`}
          loading={props.busy}
          onPress={props.onConfirm}
        />
      </View>
    </Dialog>
  );
}
