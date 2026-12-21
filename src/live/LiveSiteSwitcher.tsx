import { fontScale, token, windowSize } from "nsh";
import { isMobile } from "../shell/device";
import { LIVE_SITE_IDS } from "../shared/siteId";
import { PageTab, PageTabs } from "../ui";
import { SiteLogo } from "../ui/SiteLogo";
import type { LiveSiteOption } from "./liveModel";
import type { LiveSiteId } from "./types";

const siteOrder = new Map(LIVE_SITE_IDS.map((siteId, index) => [siteId, index]));

function tabLabel(site: LiveSiteOption) {
  return site.id === "bilibili" && !isMobile ? "哔哩哔哩" : site.label;
}

export function orderedLiveSites(sites: ReadonlyArray<LiveSiteOption>): LiveSiteOption[] {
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
  const compact = () => props.sites().length >= 6 && windowSize().width < 1152 * fontScale();
  return (
    <PageTabs label="直播平台" indicatorColor={token(`site-accent-${props.selected()}`)} compact={compact()}>
      <Each of={orderedLiveSites(props.sites())} key={(item) => item.id}>
        {(item) => (
          <PageTab
            label={tabLabel(item())}
            compact={compact()}
            selected={props.selected() === item().id}
            icon={<SiteLogo siteId={item().id} className="size-5" />}
            accessibilityLabel={`切换到 ${item().label} 直播`}
            testID={`live-site-${item().id}`}
            onPress={() => props.onSelect(item().id)}
          />
        )}
      </Each>
    </PageTabs>
  );
}
