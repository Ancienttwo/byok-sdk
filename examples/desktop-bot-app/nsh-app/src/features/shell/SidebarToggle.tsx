import { t } from "../../i18n.ts";
import { sidebarHidden, toggleSidebar } from "../../store.ts";
import { Button, Icon } from "../../ui/index.ts";

/**
 * The page header's sidebar button (owner 2026-12-11), first in the row before the page's title: it folds the whole
 * left sidebar away and brings it back, as the inspector's buttons do for the right panel.
 */
export function SidebarToggle() {
  return (
    <Button
      variant="ghost"
      testID="sidebar-toggle"
      size="icon-sm"
      accessibilityLabel={sidebarHidden() ? t("shell.showSidebar") : t("shell.hideSidebar")}
      onPress={toggleSidebar}
    >
      <Icon name="panel-left" />
    </Button>
  );
}
