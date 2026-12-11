import { Text, View } from "nsh";
import brand from "../../../../brand.config.ts";
import { t } from "../../i18n.ts";
import { autoUpdate, installUpdate, isQuitting, isRecoveryBusy, updateView } from "../../store.ts";
import { ReleasePageLink } from "../settings/ReleasePageLink.tsx";
import { Button, Icon } from "../../ui/index.ts";

/**
 * The sidebar's update notice (#2929), above Usage: once an update is downloaded and ready, its version and one
 * Restart and update press, which installs at once (the notice already says work in progress stops). An update the app
 * cannot install in place offers the brand's download page instead. With Update automatically on, the update also
 * installs by itself once the app is idle (ADR-0071); Settings › Updates shows the same update with its details.
 */
export function UpdateReadyNotice() {
  const update = () => updateView().update ?? null;
  const staged = () => updateView().staged;
  const manual = () => update()?.canInstall === false;
  const installing = () => updateView().running === "install";
  return (
    <If when={update() !== null && (staged() || manual()) ? update() : null}>
      {(ready) => (
        <View class="px-2 pb-2">
          <View
            testID="update-ready"
            accessibilityLiveRegion="polite"
            class="gap-2 rounded-lg border border-sidebar-border bg-background p-3"
          >
            <View class="flex-row items-start gap-2">
              <Icon name="circle-arrow-up" class="text-link" />
              <View class="flex-1 min-w-0 gap-0.5">
                <Text testID="update-ready-title" class="text-sm font-medium text-foreground">
                  {t(staged() ? "update.readyTitle" : "update.manualTitle", { version: ready().version })}
                </Text>
                <Text class="text-xs text-muted-foreground">
                  {t(staged() ? (autoUpdate().on ? "update.readyDetailAuto" : "update.readyDetail") : "update.manualDetail", { product: brand.productName })}
                </Text>
              </View>
            </View>
            <If
              when={staged()}
              else={
                <ReleasePageLink
                  testID="update-ready-link"
                  label={t("update.releasePage")}
                  releasePageUrl={brand.releasePageUrl}
                  allowedOrigins={brand.externalOrigins}
                />
              }
            >
              <Button
                testID="update-ready-install"
                size="sm"
                loading={installing()}
                disabled={updateView().running !== null || isQuitting() || isRecoveryBusy()}
                onPress={() => void installUpdate()}
              >
                {t("update.install")}
              </Button>
            </If>
          </View>
        </View>
      )}
    </If>
  );
}
