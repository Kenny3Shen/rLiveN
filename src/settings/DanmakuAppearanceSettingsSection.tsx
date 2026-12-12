import { resource, signal, Text, View } from "nsh";
import { Settings, type DanmakuAppearance } from "rlive-native";
import { Button } from "../ui";
import { DEFAULT_DANMAKU_APPEARANCE } from "./danmakuAppearance";
import { SettingsLabel, SettingsRow, SettingsSectionFrame } from "./SettingsSectionFrame";
import { SettingsSlider } from "./SettingsSlider";

type Field = {
  key: keyof DanmakuAppearance;
  id: string;
  label: string;
  hint?: string;
  min: number;
  max: number;
  step: number;
  scale: number;
  format: (value: number) => string;
};

const percent = (value: number) => `${value}%`;
const fields: readonly Field[] = [
  {
    key: "area",
    id: "area",
    label: "显示区域",
    hint: "普通弹幕在画面上方可使用的高度比例。",
    min: 10,
    max: 100,
    step: 5,
    scale: 100,
    format: percent,
  },
  {
    key: "opacity",
    id: "opacity",
    label: "不透明度",
    min: 0,
    max: 100,
    step: 1,
    scale: 100,
    format: percent,
  },
  {
    key: "fontSize",
    id: "font-size",
    label: "弹幕字号",
    min: 12,
    max: 36,
    step: 1,
    scale: 1,
    format: (value) => `${value}px`,
  },
  {
    key: "fontStroke",
    id: "font-stroke",
    label: "字体描边",
    min: 0,
    max: 1.5,
    step: 0.5,
    scale: 1,
    hint: "调整弹幕文字轮廓宽度，设为 0 可关闭。",
    format: (value) => (value === 0 ? "关闭" : `${value.toFixed(1)}px`),
  },
  {
    key: "speed",
    id: "speed",
    label: "滚动速度",
    min: 50,
    max: 200,
    step: 10,
    scale: 1,
    hint: "调整普通弹幕的滚动速度。",
    format: (value) => `${(value / DEFAULT_DANMAKU_APPEARANCE.speed).toFixed(1)}×`,
  },
];

type SaveStatus = { kind: "success" } | { kind: "error"; attempted: DanmakuAppearance };

function sliderValue(field: Field, appearance: DanmakuAppearance) {
  const value = appearance[field.key] * field.scale;
  return field.scale === 100 ? Math.round(value) : value;
}

export function DanmakuAppearanceSettingsSection(
  props: {
    title?: string;
    compact?: boolean;
    onSaved?: (appearance: DanmakuAppearance) => void;
  } = {},
) {
  const loaded = resource(() => Settings.getDanmakuAppearance());
  const draft = signal<DanmakuAppearance | null>(null);
  const saving = signal(false);
  const status = signal<SaveStatus | null>(null);

  async function save(appearance: DanmakuAppearance) {
    if (saving()) return;
    saving.set(true);
    draft.set(appearance);
    status.set(null);
    try {
      const { opacity, fontSize, speed, area, fontStroke } = appearance;
      const saved = await Settings.setDanmakuAppearance(opacity, fontSize, speed, area, fontStroke);
      loaded.mutate(saved);
      props.onSaved?.(saved);
      if (!props.compact) status.set({ kind: "success" });
    } catch {
      status.set({ kind: "error", attempted: appearance });
    } finally {
      draft.set(null);
      saving.set(false);
    }
  }

  function adjust(field: Field, value: number, commit: boolean) {
    const confirmed = loaded();
    if (!confirmed || saving() || !Number.isFinite(value)) return;
    const next = { ...confirmed, [field.key]: value / field.scale };
    status.set(null);
    if (!commit) {
      draft.set(next);
    } else if (sliderValue(field, confirmed) !== value) {
      void save(next);
    } else {
      draft.set(null);
    }
  }

  return (
    <SettingsSectionFrame title={props.title ?? "直播飘屏"} testID="settings-danmaku-appearance">
      <If when={loaded() === undefined && loaded.state() !== "errored"}>
        <SettingsRow
          title="正在读取飘屏外观"
          testID="settings-danmaku-loading"
          last
          compact={props.compact}
        />
      </If>
      <If when={loaded.state() === "errored"}>
        <SettingsRow
          testID="settings-danmaku-load-error"
          title="飘屏外观读取失败"
          last
          compact={props.compact}
          control={
            <Button
              label="重试"
              size="sm"
              accessibilityLabel="重试读取飘屏外观"
              testID="settings-danmaku-load-retry"
              onPress={() => void loaded.refetch()}
            />
          }
        />
      </If>

      <If when={loaded()}>
        {(confirmed) => (
          <View class="flex-col">
            {fields.map((field, index) => {
              const value = () => sliderValue(field, draft() ?? confirmed());
              return (
                <SettingsRow
                  testID={`settings-danmaku-${field.id}-row`}
                  title={
                    <SettingsLabel title={field.label} hint={field.hint} compact={props.compact} />
                  }
                  last={index === fields.length - 1}
                  compact={props.compact}
                  control={
                    <SettingsSlider
                      testID={`settings-danmaku-${field.id}`}
                      label={field.label}
                      value={value()}
                      displayValue={field.format(value())}
                      min={field.min}
                      max={field.max}
                      step={field.step}
                      disabled={saving()}
                      onPreview={(value) => adjust(field, value, false)}
                      onCommit={(value) => adjust(field, value, true)}
                      compact={props.compact}
                    />
                  }
                />
              );
            })}
          </View>
        )}
      </If>

      <If when={status()?.kind === "success"}>
        <View class="px-4 pb-3">
          <Text
            testID="settings-danmaku-save-success"
            accessibilityLiveRegion="polite"
            class="text-sm text-primary"
          >
            飘屏外观已保存
          </Text>
        </View>
      </If>
      <If when={status()?.kind === "error"}>
        <View class="flex-row items-center gap-3 px-4 pb-3">
          <Text testID="settings-danmaku-save-error" role="alert" class="text-sm text-destructive">
            飘屏外观保存失败
          </Text>
          <View class="min-w-0 flex-1" />
          <Button
            label="重试"
            size="sm"
            accessibilityLabel="重试保存飘屏外观"
            testID="settings-danmaku-save-retry"
            onPress={() => {
              const current = status();
              if (current?.kind === "error") void save(current.attempted);
            }}
          />
        </View>
      </If>
    </SettingsSectionFrame>
  );
}
