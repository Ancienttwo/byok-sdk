import { cleanup, effect, untracked, type ViewRef } from "nsh";
import { shortcutLabel } from "../../desktop.ts";
import { t } from "../../i18n.ts";
import { inspector, toggleInspector } from "../../store.ts";
import { IconButton } from "../../ui/index.ts";

/** Set when the panel's own Hide button closed it, so the page's Show button takes the focus as it comes back. */
let focusOnReturn = false;

/**
 * The page header's Show inspector button (DESIGN.md §23): shown while the right panel is closed. While it is open,
 * Hide sits at the end of the panel's own tab strip (`InspectorHideButton`), as in a browser-like side panel.
 */
export function InspectorShowButton() {
  let node: ViewRef | undefined;
  cleanup(() => {
    node = undefined;
  });
  effect(() => {
    if (inspector() !== null || !focusOnReturn) return;
    focusOnReturn = false;
    untracked(() => node?.focus());
  });
  return (
    <If when={inspector() === null}>
      <IconButton
        testID="inspector-toggle"
        icon="inspector"
        size="sm"
        accessibilityLabel={t("shell.showInspector")}
        accessibilityHint={shortcutLabel("mod+alt+i")}
        ref={(next) => {
          node = next;
        }}
        onPress={toggleInspector}
      />
    </If>
  );
}

/** The right panel's Hide button, at the end of its tab strip; the focus goes back to the page's Show button. */
export function InspectorHideButton() {
  return (
    <IconButton
      testID="inspector-close"
      icon="inspector"
      size="sm"
      selected
      accessibilityLabel={t("shell.hideInspector")}
      accessibilityHint={shortcutLabel("mod+alt+i")}
      onPress={() => {
        focusOnReturn = true;
        toggleInspector();
      }}
    />
  );
}
