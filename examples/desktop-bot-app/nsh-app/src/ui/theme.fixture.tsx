import { colorScheme, mount, signal, Text, token, View } from "nsh";
import { appearance, setAppearance } from "../store.ts";
import {
  Badge,
  Bubble,
  Button,
  Card,
  HostStateBadge,
  Input,
  ListItem,
  MarkdownView,
  Notice,
  SettingsGroup,
  SettingsRow,
  Surface,
  Switch,
  Tab,
  Tabs,
  Textarea,
} from "./index.ts";
import {
  accentClass,
  captionTextClass,
  focusRingClass,
  noticeLook,
  platformLook,
  platformTextFont,
  radiusClass,
  setPlatformLookPreview,
  settingsLook,
  switchLook,
  windowBackdrop,
  type RadiusRole,
} from "./tokens.ts";

const switchChecked = signal(false);
const settingSwitch = signal(true);
const activeTab = signal<"a" | "b">("a");

/** Every semantic token the UI layer reads, resolved in the appearance shown (`#rrggbbaa` or points). */
const SNAPSHOT_TOKENS = [
  "radius",
  "radius-control",
  "radius-inner",
  "radius-composer",
  "windows-radius",
  "windows-radius-control",
  "windows-radius-inner",
  "windows-radius-composer",
  "windows-primary",
  "windows-primary-foreground",
  "windows-bubble-user",
  "windows-bubble-user-foreground",
  "background",
  "foreground",
  "card",
  "card-foreground",
  "popover",
  "popover-foreground",
  "primary",
  "primary-foreground",
  "bubble-user",
  "bubble-user-foreground",
  "secondary",
  "secondary-foreground",
  "muted",
  "muted-foreground",
  "tertiary-foreground",
  "accent",
  "accent-foreground",
  "success",
  "warning",
  "destructive",
  "destructive-foreground",
  "border",
  "border-subtle",
  "input",
  "segmented-thumb",
  "ai-narrative",
  "ai-narrative-foreground",
  "ai-narrative-rule",
  "sidebar",
  "sidebar-foreground",
  "badge-primary",
  "badge-success",
  "badge-warning",
  "badge-danger",
  "host-starting",
  "host-starting-foreground",
  "host-running",
  "host-running-foreground",
  "host-restarting",
  "host-restarting-foreground",
  "host-stopped",
  "host-stopped-foreground",
  "host-failed",
  "host-failed-foreground",
] as const;

function tokenSnapshot(): string {
  const tokens: Record<string, string | number> = {};
  for (const name of SNAPSHOT_TOKENS) {
    tokens[name] = token(name);
  }
  return JSON.stringify({ appearance: appearance(), colorScheme: colorScheme(), tokens });
}

/**
 * What the UI layer picked for the platform: the radius class of every role, the accent fill, the focus ring, the
 * switch, the success notice and the settings rows, the caption size, the text font and the window backdrop.
 */
function platformSnapshot(): string {
  const roles: readonly RadiusRole[] = ["card", "control", "inner", "composer"];
  const radius: Record<string, string> = {};
  for (const role of roles) {
    radius[role] = radiusClass(role);
  }
  return JSON.stringify({
    look: platformLook(),
    radius,
    accent: accentClass("fill"),
    focusRing: focusRingClass(),
    switchWord: switchLook().stateWord,
    notice: noticeLook("success").frame,
    settingsIcon: settingsLook().icon,
    caption: captionTextClass(),
    textFont: platformTextFont(),
    backdrop: windowBackdrop(),
  });
}

mount(() => (
  <View testID="theme-root" class="flex-1 bg-background p-4 gap-3">
    <Text testID="token-snapshot">{tokenSnapshot()}</Text>
    <Text testID="platform-snapshot">{platformSnapshot()}</Text>

    <Card testID="grouped-card">
      <ListItem testID="grouped-row" title="Grouped Row" description="44 pt iOS row" />
    </Card>
    <Surface testID="muted-surface" tone="muted" class="p-2">
      <Text class="text-xs text-foreground">Muted Surface</Text>
    </Surface>

    <View class="flex-row items-end gap-2">
      <Input testID="field-input" accessibilityLabel="Field" placeholder="Field" />
      <Bubble testID="user-bubble">User message</Bubble>
    </View>
    <Textarea testID="composer-input" variant="composer" accessibilityLabel="Message" placeholder="Message" />

    <View class="flex-row gap-2">
      <Button testID="btn-primary" variant="primary">Primary</Button>
      <Button testID="btn-secondary" variant="secondary">Secondary</Button>
      <Button testID="btn-outline" variant="outline">Outline</Button>
      <Button testID="btn-ghost" variant="ghost">Ghost</Button>
      <Button testID="btn-danger" variant="danger">Danger</Button>
    </View>

    <Switch
      testID="ios-switch"
      checked={switchChecked()}
      label="Green Switch"
      onChange={(next) => switchChecked.set(next)}
    />

    <Tabs testID="ios-tabs" accessibilityLabel="Segmented demo">
      <Tab testID="seg-a" selected={activeTab() === "a"} onPress={() => activeTab.set("a")}>
        First
      </Tab>
      <Tab testID="seg-b" selected={activeTab() === "b"} onPress={() => activeTab.set("b")}>
        Second
      </Tab>
    </Tabs>

    <View class="flex-row gap-2">
      <Button testID="mode-light" size="sm" variant="ghost" onPress={() => setAppearance("light")}>
        Mode Light
      </Button>
      <Button testID="mode-dark" size="sm" variant="ghost" onPress={() => setAppearance("dark")}>
        Mode Dark
      </Button>
      <Button testID="mode-system" size="sm" variant="ghost" onPress={() => setAppearance("system")}>
        Mode System
      </Button>
      <Button testID="look-windows" size="sm" variant="ghost" onPress={() => setPlatformLookPreview("windows")}>
        Look Windows
      </Button>
      <Button testID="look-os" size="sm" variant="ghost" onPress={() => setPlatformLookPreview(null)}>
        Look OS
      </Button>
    </View>

    <View class="flex-row flex-wrap gap-2">
      <HostStateBadge testID="host-starting" state={{ state: "starting", pid: 1 }} />
      <HostStateBadge testID="host-running" state={{ state: "running", pid: 1, activeWork: 2 }} />
      <HostStateBadge testID="host-restarting" state={{ state: "restarting", inMs: 1200, reason: "retry" }} />
      <HostStateBadge
        testID="host-stopped"
        state={{ state: "stopped", pid: 1, reason: "clean", storeRefused: false }}
      />
      <HostStateBadge testID="host-failed" state={{ state: "failed", reason: "exit 1" }} />
      <HostStateBadge testID="host-offline" state={null} />
    </View>

    <View class="flex-row flex-wrap gap-2">
      <Badge testID="badge-neutral" variant="neutral" label="Neutral" />
      <Badge testID="badge-primary" variant="primary" label="Primary" />
      <Badge testID="badge-success" variant="success" symbol="✓" label="Success" />
      <Badge testID="badge-warning" variant="warning" symbol="!" label="Warning" />
      <Badge testID="badge-danger" variant="danger" symbol="×" label="Danger" />
    </View>

    <SettingsGroup testID="settings-group" title="Settings Group">
      <SettingsRow
        testID="settings-row"
        icon="monitor"
        title="Setting Row"
        description="Row description"
        control={
          <Switch
            testID="settings-switch"
            checked={settingSwitch()}
            accessibilityLabel="Setting Row"
            onChange={(next) => settingSwitch.set(next)}
          />
        }
      />
    </SettingsGroup>
    <Notice testID="notice-success" tone="success" title="Notice Title" description="Notice description" />

    <MarkdownView testID="cjk-markdown" markdown="中文测试" />
    <Input testID="cjk-input" accessibilityLabel="CJK" placeholder="CJK" />
  </View>
));
