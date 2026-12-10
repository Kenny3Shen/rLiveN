import { cleanup, reduceMotion, resource, signal, Text, View } from "nsh";
import { Dialog, Input, Select } from "nsh/base";
import type { AnchorFollowApi } from "../follow/types";
import { Button, Icon } from "../ui";

const UNGROUPED = "__ungrouped";

export function LiveRoomFollowDialog(props: {
  kind: "add" | "remove";
  name: string;
  api: AnchorFollowApi;
  pending: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (groupId: string | null) => void;
}) {
  const groups = resource(() => props.kind === "add", () => props.api.listTags());
  const selected = signal(UNGROUPED);
  const name = signal("");
  const creating = signal(false);
  const createError = signal<string | null>(null);
  const busy = () => props.pending || creating();
  const adding = () => props.kind === "add";
  const title = () => adding() ? `关注 ${props.name}` : "取消关注";
  let disposed = false;
  cleanup(() => { disposed = true; });

  async function createGroup() {
    const trimmed = name().trim();
    if (!trimmed || busy()) return;
    createError.set(null);
    creating.set(true);
    try {
      const group = await props.api.saveTag(trimmed, null);
      if (disposed) return;
      groups.mutate((groups() ?? []).filter((item) => item.id !== group.id).concat(group));
      selected.set(group.id);
      name.set("");
    } catch {
      if (!disposed) createError.set("分组创建失败，请检查名称是否重复。");
    } finally {
      if (!disposed) creating.set(false);
    }
  }

  const items = () => [
    { value: UNGROUPED, title: "未分组" },
    ...(groups() ?? []).map((group) => ({ value: group.id, title: group.name })),
  ];

  return (
    <Dialog
      role={adding() ? "dialog" : "alertdialog"}
      accessibilityLabel={title()}
      testID="live-room-follow-dialog"
      animation={reduceMotion() ? "none" : "fade"}
      backdropClass="bg-overlay"
      class="absolute left-1/2 top-1/2 w-[416px] max-w-full -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-xl border border-border bg-popover shadow-lg"
      closeOnEscape={!busy()}
      closeOnBackdropPress={adding() && !busy()}
      onOpenChange={({ open }) => { if (!open && !busy()) props.onCancel(); }}
    >
      <View class="gap-3 p-4">
        <Text role="header" accessibilityLevel={2} class="text-base font-semibold text-foreground">{title()}</Text>
        <If when={adding()} else={<Text class="text-sm leading-5 text-muted-foreground">取消后，{props.name} 将不再显示在关注列表。</Text>}>
          <View class="gap-1.5">
            <Text class="text-sm font-medium text-foreground">保存到</Text>
            <Select
              items={items()}
              value={selected()}
              accessibilityLabel="保存到关注分组"
              testID="live-room-follow-group"
              disabled={busy() || groups.state() === "pending"}
              onChange={({ value }) => selected.set(value ?? UNGROUPED)}
              popupClass="rounded-lg border border-border bg-popover p-1 shadow-lg"
              itemClass="rounded-md px-2 py-1.5 text-sm text-foreground hover:bg-muted focus:bg-muted selected:bg-muted"
              trigger={
                <View class="min-h-8 flex-row items-center gap-2 rounded-lg border border-input bg-background px-3 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40">
                  <Text class="min-w-0 flex-1 truncate text-sm text-foreground">{items().find((item) => item.value === selected())?.title ?? "未分组"}</Text>
                  <Icon name="chevron-down" size={14} tone="muted" />
                </View>
              }
            />
            <If when={groups.state() === "errored"}>
              <Button label="重试读取分组" variant="ghost" size="compact" class="self-start" onPress={() => groups.refetch()} />
            </If>
          </View>
          <View class="gap-1.5">
            <Text class="text-sm font-medium text-foreground">新建分组</Text>
            <View class="flex-row items-center gap-2">
              <Input
                value={name()}
                accessibilityLabel="新建分组名称"
                placeholder="分组名称"
                maxLength={32}
                disabled={busy()}
                class="min-h-8 min-w-0 flex-1 rounded-lg border border-input bg-background px-3 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                onChange={({ value }) => { name.set(value); createError.set(null); }}
              />
              <Button label="新建" size="sm" loading={creating()} disabled={busy() || !name().trim()} onPress={() => void createGroup()} />
            </View>
          </View>
        </If>
        <If when={props.error ?? createError()}>
          {(error) => <Text role="alert" class="text-sm text-destructive">{error()}</Text>}
        </If>
      </View>
      <View class="flex-row justify-end gap-2 border-t border-border bg-muted/50 p-4">
        <Button label="取消" size="sm" disabled={busy()} onPress={props.onCancel} />
        <Button
          label={adding() ? "确认关注" : "取消关注"}
          size="sm"
          variant={adding() ? "primary" : "danger"}
          loading={props.pending}
          disabled={busy() || (adding() && groups.state() === "pending")}
          testID="live-room-follow-confirm"
          onPress={() => props.onConfirm(selected() === UNGROUPED ? null : selected())}
        />
      </View>
    </Dialog>
  );
}
