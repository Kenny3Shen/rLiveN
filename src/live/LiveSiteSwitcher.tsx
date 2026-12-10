import { Text, token, View } from "nsh";
import { Tab, Tabs } from "nsh/base";
import { LIVE_SITE_IDS } from "../shared/siteId";
import { SiteLogo } from "../ui/SiteLogo";
import type { LiveSiteOption } from "./liveModel";
import type { LiveSiteId } from "./types";

const siteOrder = new Map(LIVE_SITE_IDS.map((siteId, index) => [siteId, index]));

function orderedSites(sites: ReadonlyArray<LiveSiteOption>): LiveSiteOption[] {
  return [...sites].sort(
    (left, right) =>
      (siteOrder.get(left.id) ?? Number.MAX_SAFE_INTEGER) -
      (siteOrder.get(right.id) ?? Number.MAX_SAFE_INTEGER),
  );
}

export function LiveSiteSwitcher(props: {
  sites: () => ReadonlyArray<LiveSiteOption>;
  selected: () => LiveSiteId;
  onSelect: (siteId: LiveSiteId) => void;
}) {
  return (
    <Tabs
      accessibilityLabel="直播平台"
      orientation="horizontal"
      class="h-full min-w-0 flex-1 flex-row items-stretch justify-center gap-1"
    >
      <Each of={orderedSites(props.sites())} key={(item) => item.id}>
        {(item) => {
          const active = () => props.selected() === item().id;
          return (
            <Tab
              selected={active()}
              accessibilityLabel={`切换到 ${item().label} 直播`}
              testID={`live-site-${item().id}`}
              class="group h-full shrink-0 flex-row items-stretch transition-colors duration-150 hover:bg-muted/45 active:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
              onPress={() => props.onSelect(item().id)}
            >
              <View class="relative h-full flex-row items-center gap-2 px-4">
                <SiteLogo siteId={item().id} className="size-5" />
                <Text class="text-sm font-medium text-muted-foreground group-hover:text-foreground group-selected:text-foreground">
                  {item().label}
                </Text>
                <If when={active()}>
                  <View
                    class="absolute inset-x-3 bottom-[-1px] h-0.5 rounded-full"
                    style={{ backgroundColor: token(`site-accent-${item().id}`) }}
                  />
                </If>
              </View>
            </Tab>
          );
        }}
      </Each>
    </Tabs>
  );
}
