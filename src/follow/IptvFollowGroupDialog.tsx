import { cleanup, Scroll, signal, Text, View } from "nsh";
import { Button, ConfirmDialog, Dialog, Input, Separator } from "../ui";
import {
  IptvFollowFeedback,
  type IptvFollowFeedbackState,
} from "./IptvFollowFeedback";

const GROUP_NAME_MAX = 32;

type FollowGroup = {
  id: string;
  name: string;
};

const groupCopy = {
  favorite: {
    label: "视频收藏栏",
    description: "右键视频卡片可选择收藏栏或移动已收藏的视频。",
    countUnit: "个视频",
    deleteDescription: "其中的视频会移回默认收藏栏，不会取消收藏。",
    footer: "默认收藏栏始终保留。",
  },
  anchor: {
    label: "主播关注分组",
    description: "分组只用于整理主播关注，不会改变关注状态。",
    countUnit: "位主播",
    deleteDescription: "主播不会被取消关注。属于多个分组的主播会显示在下一个仍存在的分组，其余移至未分组。",
    footer: "另有未分组主播。",
  },
  iptv: {
    label: "IPTV 关注分组",
    description: "分组只用于整理关注频道，不会改变播放列表分类。",
    countUnit: "个频道",
    deleteDescription: "其中的频道会移至未分组，不会被取消关注。",
    footer: "另有未分组频道。",
  },
  video: {
    label: "视频关注分组",
    description: "分组只用于整理视频关注，不会改变关注状态。",
    countUnit: "位 UP 主",
    deleteDescription: "其中的 UP 主会移至未分组，不会被取消关注。",
    footer: "未分组 UP 主仍会保留。",
  },
};

export function FollowGroupManagerDialog(props: {
  scope?: keyof typeof groupCopy;
  groups: () => readonly FollowGroup[];
  counts: () => ReadonlyMap<string, number>;
  busy: () => boolean;
  writing: () => string | null;
  feedback: () => IptvFollowFeedbackState | null;
  onClose: () => void;
  onSave: (name: string, id: string | null) => Promise<boolean>;
  onRemove: (group: FollowGroup) => Promise<boolean>;
}) {
  const scope = props.scope ?? "iptv";
  const copy = groupCopy[scope];
  const noun = scope === "favorite" ? "收藏栏" : "分组";
  const prefix = scope === "favorite" ? "video-favorite-group" : `${scope}-follow-group`;
  const rowID = (action: string, id: string) => `${prefix}-${action}${scope === "iptv" ? "-" : ":"}${id}`;
  const name = signal("");
  const nameError = signal("");
  const editing = signal<FollowGroup | null>(null);
  const pendingDelete = signal<FollowGroup | null>(null);

  let disposed = false;
  cleanup(() => {
    disposed = true;
  });

  const busy = props.busy;
  function startRename(group: FollowGroup) {
    if (busy()) return;
    editing.set(group);
    name.set(group.name);
    nameError.set("");
    pendingDelete.set(null);
  }

  function cancelEdit() {
    if (busy()) return;
    editing.set(null);
    name.set("");
    nameError.set("");
  }

  async function saveName() {
    if (busy()) return;
    const value = name().trim();
    if (value.length === 0) {
      nameError.set(`请输入${noun}名称。`);
      return;
    }

    nameError.set("");
    const current = editing();
    const saved = await props.onSave(value, current?.id ?? null);
    if (!saved || disposed) return;
    editing.set(null);
    name.set("");
  }

  function requestDelete(group: FollowGroup) {
    if (busy()) return;
    cancelEdit();
    pendingDelete.set(group);
  }

  async function confirmDelete() {
    const group = pendingDelete();
    if (!group || busy()) return;
    await props.onRemove(group);
    if (!disposed) pendingDelete.set(null);
  }

  return (
    <Dialog
      testID={`${prefix}-dialog`}
      accessibilityLabel={`管理${copy.label}`}
      accessibilityDescription={copy.description}
      class="m-auto w-128 max-w-[92%] max-h-[90%] overflow-hidden rounded-(--radius-card)"
      closeOnBackdropPress={!busy()}
      closeOnEscape={!busy()}
      onOpenChange={({ open }) => {
        if (!open && !busy()) props.onClose();
      }}
    >
      <Scroll class="min-h-0 shrink" contentClass="gap-4 p-4">
        <View class="gap-1">
          <Text role="header" accessibilityLevel={1} class="text-lg font-semibold text-foreground">
            管理{copy.label}
          </Text>
          <Text class="text-sm text-muted-foreground">{copy.description}</Text>
        </View>

        <View class="gap-2 rounded-(--radius) border border-border bg-background/50 p-3">
          <Text class="text-sm font-medium text-foreground">
            {editing() === null ? `新建${noun}` : `重命名“${editing()?.name}”`}
          </Text>
          <View class="flex-row items-center gap-2">
            <Input
              testID={`${prefix}-name-input`}
              value={name()}
              onChange={({ value }) => {
                name.set(value);
                nameError.set("");
              }}
              onSubmit={() => void saveName()}
              placeholder={`${noun}名称`}
              accessibilityLabel={`${copy.label}名称`}
              maxLength={GROUP_NAME_MAX}
              readonly={busy()}
              autoCorrect={false}
              class="min-w-0 flex-1"
            />
            <Button
              label={editing() === null ? "创建" : "保存名称"}
              variant="primary"
              size="sm"
              loading={
                busy() &&
                props.writing() ===
                  (editing() === null ? "group:create" : `group:rename:${editing()!.id}`)
              }
              disabled={busy() || !name().trim()}
              accessibilityLabel={
                editing() === null
                  ? `创建${copy.label}`
                  : `保存${copy.label}名称`
              }
              testID={`${prefix}-save`}
              onPress={() => void saveName()}
            />
            <If when={editing() !== null}>
              <Button
                label="取消"
                variant="ghost"
                size="sm"
                disabled={busy()}
                accessibilityLabel={`取消编辑${noun}名称`}
                testID={`${prefix}-cancel-edit`}
                onPress={cancelEdit}
              />
            </If>
          </View>
          <If when={nameError()}>
            <Text role="alert" class="text-sm text-destructive">
              {nameError()}
            </Text>
          </If>
        </View>

        <If when={props.feedback()}>
          {(current) => (
            <IptvFollowFeedback
              kind={current().kind}
              text={current().text}
              testID={`${prefix}-feedback`}
            />
          )}
        </If>

        <Separator />

        <View class="gap-2">
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-sm font-medium text-foreground">已有{noun}</Text>
            <Text class="text-sm text-muted-foreground">
              {props.groups().length} 个{noun}
            </Text>
          </View>

          <If when={props.groups().length === 0}>
            <View class="items-center gap-2 rounded-(--radius) border border-border bg-background/60 p-6">
              <Text class="text-sm font-medium text-foreground">还没有自定义{noun}</Text>
              <Text class="text-center text-sm text-muted-foreground">
                输入名称创建后，可在这里重命名或删除。
              </Text>
            </View>
          </If>

          <If when={props.groups().length > 0}>
            <Scroll
              style={{ maxHeight: 288 }}
              class="min-h-0"
              contentClass="gap-1 py-1"
              accessibilityLabel={`${copy.label}列表`}
              testID={`${prefix}-list`}
            >
              <Each of={props.groups()} key={(group) => group.id}>
                {(group) => (
                  <View
                    testID={rowID("row", group().id)}
                    class="border-b border-border py-2"
                  >
                    <View class="flex-row items-center gap-2">
                      <View class="min-w-0 flex-1 gap-0.5">
                        <Text class="min-w-0 truncate text-sm font-medium text-foreground">
                          {group().name}
                        </Text>
                        <Text class="text-sm text-muted-foreground">
                          {props.counts().get(group().id) ?? 0} {copy.countUnit}
                        </Text>
                      </View>
                      <Button
                        label="重命名"
                        variant="ghost"
                        size="sm"
                        disabled={busy()}
                        accessibilityLabel={`重命名${noun} ${group().name}`}
                        testID={rowID("rename", group().id)}
                        onPress={() => startRename(group())}
                      />
                      <Button
                        label="删除"
                        variant="danger"
                        size="sm"
                        disabled={busy()}
                        accessibilityLabel={`删除${noun} ${group().name}`}
                        testID={rowID("delete", group().id)}
                        onPress={() => requestDelete(group())}
                      />
                    </View>
                  </View>
                )}
              </Each>
            </Scroll>
          </If>
        </View>

      </Scroll>
      <View class="shrink-0 flex-row items-center gap-3 border-t border-border bg-muted/50 px-4 py-3">
        <Text class="min-w-0 flex-1 text-sm text-muted-foreground">
          共 {props.groups().length} 个{noun}，{copy.footer}
        </Text>
        <Button
          label="完成"
          variant="primary"
          size="sm"
          disabled={busy()}
          accessibilityLabel={`完成管理${copy.label}`}
          testID={`${prefix}-dialog-done`}
          onPress={props.onClose}
        />
      </View>
      <ConfirmDialog
        open={pendingDelete() !== null}
        icon="trash"
        title={`删除${noun}「${pendingDelete()?.name}」？`}
        description={copy.deleteDescription}
        confirmLabel={`删除${noun}`}
        testID={`${prefix}-delete-confirm`}
        cancelTestID={`${prefix}-delete-cancel`}
        confirmTestID={`${prefix}-delete-confirm-action`}
        busy={busy()}
        onCancel={() => pendingDelete.set(null)}
        onConfirm={() => void confirmDelete()}
      />
    </Dialog>
  );
}

export const IptvFollowGroupDialog = FollowGroupManagerDialog;
