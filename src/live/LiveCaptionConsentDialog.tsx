import { reduceMotion, Text, View } from "nsh";
import { Dialog } from "nsh/base";
import { Button } from "../ui";

const CONSENT_DESCRIPTION =
  "首次开启且缺少本机语音识别资源时，会先下载所需模型。播放音频只在本机处理，不会上传。准备期间可能需要一段时间。";

export function LiveCaptionConsentDialog(props: {
  open: boolean;
  onCancel: () => void;
  onEnable: () => void;
}) {
  return (
    <Dialog
      open={props.open}
      testID="live-captions-consent"
      role="alertdialog"
      accessibilityLabel="开启语音字幕"
      accessibilityDescription={CONSENT_DESCRIPTION}
      animation={reduceMotion() ? "none" : "fade"}
      backdropClass="bg-overlay backdrop-blur-xs"
      class="absolute left-1/2 top-1/2 w-[416px] max-w-full -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-[16.8px] border border-border bg-popover shadow-lg"
      closeOnBackdropPress={false}
      closeOnEscape
      onOpenChange={({ open }) => {
        if (!open) props.onCancel();
      }}
    >
      <View class="gap-3 p-4">
        <Text role="header" accessibilityLevel={2} class="text-base font-medium leading-6 text-foreground">
          开启语音字幕
        </Text>
        <Text class="text-sm leading-5 text-muted-foreground">{CONSENT_DESCRIPTION}</Text>
      </View>
      <View class="flex-row justify-end gap-2 border-t border-border bg-muted/50 p-4">
        <Button
          label="取消"
          size="sm"
          testID="live-captions-consent-cancel"
          onPress={props.onCancel}
        />
        <Button
          label="开启语音字幕"
          size="sm"
          variant="primary"
          testID="live-captions-consent-enable"
          onPress={props.onEnable}
        />
      </View>
    </Dialog>
  );
}
