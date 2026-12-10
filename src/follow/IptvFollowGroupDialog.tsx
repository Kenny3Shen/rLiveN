import { cleanup, reduceMotion, Scroll, signal, Text, View } from "nsh";
import { Dialog, Input } from "nsh/base";
import { Button, Separator } from "../ui";
import {
  IptvFollowFeedback,
  type IptvFollowFeedbackState,
} from "./IptvFollowFeedback";

const GROUP_NAME_MAX = 32;

type FollowGroup = {
  id: string;
  name: string;
};

type FollowGroupDialogScope = "iptv" | "anchor";

function scopeCopy(scope: FollowGroupDialogScope) {
  if (scope === "anchor") {
    return {
      dialogTestID: "anchor-follow-group-dialog",
      accessibilityLabel: "管理主播关注分组",
      accessibilityDescription:
        "创建、重命名或删除关注分组；删除分组不会取消关注主播。",
      title: "管理主播关注分组",
      description: "分组只用于整理主播关注，不会改变关注状态。",
      inputTestID: "anchor-follow-group-name-input",
      inputLabel: "主播关注分组名称",
      saveTestID: "anchor-follow-group-save",
      createAccessibilityLabel: "创建主播关注分组",
      renameAccessibilityLabel: "保存主播关注分组名称",
      cancelEditTestID: "anchor-follow-group-cancel-edit",
      feedbackTestID: "anchor-follow-group-feedback",
      countUnit: "位主播",
      listAccessibilityLabel: "主播关注分组列表",
      listTestID: "anchor-follow-group-list",
      rowTestID: (id: string) => `anchor-follow-group-row:${id}`,
      renameTestID: (id: string) => `anchor-follow-group-rename:${id}`,
      deleteTestID: (id: string) => `anchor-follow-group-delete:${id}`,
      deleteConfirmTestID: "anchor-follow-group-delete-confirm",
      deleteCancelTestID: "anchor-follow-group-delete-cancel",
      deleteConfirmActionTestID: "anchor-follow-group-delete-confirm-action",
      deleteDescription:
        "旧记录有多个分组时，主播会改为显示下一个仍存在的分组；没有其他分组时显示为未分组，不会被取消关注。",
      footer: "另有未分组主播。",
      doneTestID: "anchor-follow-group-dialog-done",
      doneAccessibilityLabel: "完成管理主播关注分组",
    };
  }
  return {
    dialogTestID: "iptv-follow-group-dialog",
    accessibilityLabel: "管理 IPTV 关注分组",
    accessibilityDescription:
      "创建、重命名或删除关注分组，删除分组后频道仍会保留在未分组。",
    title: "管理 IPTV 关注分组",
    description: "分组只用于整理关注频道，不会改变播放列表分类。",
    inputTestID: "iptv-follow-group-name-input",
    inputLabel: "IPTV 关注分组名称",
    saveTestID: "iptv-follow-group-save",
    createAccessibilityLabel: "创建 IPTV 关注分组",
    renameAccessibilityLabel: "保存 IPTV 关注分组名称",
    cancelEditTestID: "iptv-follow-group-cancel-edit",
    feedbackTestID: "iptv-follow-group-feedback",
    countUnit: "个频道",
    listAccessibilityLabel: "IPTV 关注分组列表",
    listTestID: "iptv-follow-group-list",
    rowTestID: (id: string) => `iptv-follow-group-row-${id}`,
    renameTestID: (id: string) => `iptv-follow-group-rename-${id}`,
    deleteTestID: (id: string) => `iptv-follow-group-delete-${id}`,
    deleteConfirmTestID: "iptv-follow-group-delete-confirm",
    deleteCancelTestID: "iptv-follow-group-delete-cancel",
    deleteConfirmActionTestID: "iptv-follow-group-delete-confirm-action",
    deleteDescription: "其中的频道会移至未分组，不会被取消关注。",
    footer: "另有未分组频道。",
    doneTestID: "iptv-follow-group-dialog-done",
    doneAccessibilityLabel: "完成管理 IPTV 关注分组",
  };
}

export function FollowGroupManagerDialog(props: {
  scope?: FollowGroupDialogScope;
  groups: () => readonly FollowGroup[];
  counts: () => ReadonlyMap<string, number>;
  busy: () => boolean;
  writing: () => string | null;
  feedback: () => IptvFollowFeedbackState | null;
  onClose: () => void;
  onSave: (name: string, id: string | null) => Promise<boolean>;
  onRemove: (group: FollowGroup) => Promise<boolean>;
}) {
  const copy = scopeCopy(props.scope ?? "iptv");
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
      nameError.set("请输入分组名称。");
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

  async function confirmDelete(group: FollowGroup) {
    if (busy()) return;
    const removed = await props.onRemove(group);
    if (!removed || disposed) return;
    pendingDelete.set(null);
  }

  return (
    <Dialog
      testID={copy.dialogTestID}
      accessibilityLabel={copy.accessibilityLabel}
      accessibilityDescription={copy.accessibilityDescription}
      animation={reduceMotion() ? "none" : "fade"}
      backdropClass="bg-background/65"
      class="w-128 max-w-full rounded-xl border border-border bg-popover p-5 shadow-lg"
      closeOnBackdropPress={!busy()}
      closeOnEscape={!busy()}
      onOpenChange={({ open }) => {
        if (!open && !busy()) props.onClose();
      }}
    >
      <View class="gap-4">
        <View class="gap-1">
          <Text role="header" accessibilityLevel={1} class="text-lg font-semibold text-foreground">
            {copy.title}
          </Text>
          <Text class="text-sm text-muted-foreground">{copy.description}</Text>
        </View>

        <View class="gap-2 rounded-(--radius) border border-border bg-background/50 p-3">
          <Text class="text-sm font-medium text-foreground">
            {editing() === null ? "新建分组" : `重命名“${editing()?.name}”`}
          </Text>
          <View class="flex-row items-center gap-2">
            <Input
              testID={copy.inputTestID}
              value={name()}
              onChange={({ value }) => {
                name.set(value);
                nameError.set("");
              }}
              onSubmit={() => void saveName()}
              placeholder="分组名称"
              accessibilityLabel={copy.inputLabel}
              maxLength={GROUP_NAME_MAX}
              readonly={busy()}
              autoCorrect={false}
              class="h-9 min-w-0 flex-1 rounded-(--radius) border border-input bg-background px-3 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring"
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
                  ? copy.createAccessibilityLabel
                  : copy.renameAccessibilityLabel
              }
              testID={copy.saveTestID}
              onPress={() => void saveName()}
            />
            <If when={editing() !== null}>
              <Button
                label="取消"
                variant="ghost"
                size="sm"
                disabled={busy()}
                accessibilityLabel="取消编辑分组名称"
                testID={copy.cancelEditTestID}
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
              testID={copy.feedbackTestID}
            />
          )}
        </If>

        <Separator />

        <View class="gap-2">
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-sm font-medium text-foreground">已有分组</Text>
            <Text class="text-sm text-muted-foreground">
              {props.groups().length} 个分组
            </Text>
          </View>

          <If when={props.groups().length === 0}>
            <View class="items-center gap-2 rounded-(--radius) border border-border bg-background/60 p-6">
              <Text class="text-sm font-medium text-foreground">还没有自定义分组</Text>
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
              accessibilityLabel={copy.listAccessibilityLabel}
              testID={copy.listTestID}
            >
              <Each of={props.groups()} key={(group) => group.id}>
                {(group) => (
                  <View
                    testID={copy.rowTestID(group().id)}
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
                        accessibilityLabel={`重命名分组 ${group().name}`}
                        testID={copy.renameTestID(group().id)}
                        onPress={() => startRename(group())}
                      />
                      <Button
                        label="删除"
                        variant="danger"
                        size="sm"
                        disabled={busy()}
                        accessibilityLabel={`删除分组 ${group().name}`}
                        testID={copy.deleteTestID(group().id)}
                        onPress={() => requestDelete(group())}
                      />
                    </View>
                  </View>
                )}
              </Each>
            </Scroll>
          </If>
        </View>

        <If when={pendingDelete()}>
          {(group) => (
            <View
              testID={copy.deleteConfirmTestID}
              class="gap-2 rounded-(--radius) border border-destructive/35 bg-destructive/10 p-3"
            >
              <Text role="alert" class="text-sm text-destructive">
                删除“{group().name}”？{copy.deleteDescription}
              </Text>
              <View class="flex-row items-center justify-end gap-2">
                <Button
                  label="取消"
                  size="sm"
                  variant="ghost"
                  disabled={busy()}
                  accessibilityLabel="取消删除分组"
                  testID={copy.deleteCancelTestID}
                  onPress={() => pendingDelete.set(null)}
                />
                <Button
                  label="删除分组"
                  size="sm"
                  variant="danger"
                  loading={props.writing() === `group:remove:${group().id}`}
                  disabled={busy() && props.writing() !== `group:remove:${group().id}`}
                  accessibilityLabel={`确认删除分组 ${group().name}`}
                  testID={copy.deleteConfirmActionTestID}
                  onPress={() => void confirmDelete(group())}
                />
              </View>
            </View>
          )}
        </If>

        <View class="flex-row items-center gap-3">
          <Text class="min-w-0 flex-1 text-sm text-muted-foreground">
            共 {props.groups().length} 个分组，{copy.footer}
          </Text>
          <Button
            label="完成"
            variant="primary"
            size="sm"
            disabled={busy()}
            accessibilityLabel={copy.doneAccessibilityLabel}
            testID={copy.doneTestID}
            onPress={props.onClose}
          />
        </View>
      </View>
    </Dialog>
  );
}

export const IptvFollowGroupDialog = FollowGroupManagerDialog;
