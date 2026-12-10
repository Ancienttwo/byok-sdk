import { colorScheme, mount, signal, Text, token, View } from "nsh";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Foreground,
  Input,
  Progress,
  RadioGroup,
  RadioGroupItem,
  Switch,
  Tabs,
  TabsList,
  TabsTrigger,
  uiFont,
} from "./index.ts";

/**
 * The kit's theme fixture (src/ui/README.md § Tokens): it shows every token the kit and the app read, resolved in the
 * appearance shown, and one of each variant the theme test measures. It imports the kit only.
 */
const SNAPSHOT_TOKENS = [
  "radius",
  "background",
  "foreground",
  "card",
  "card-foreground",
  "popover",
  "popover-foreground",
  "primary",
  "primary-foreground",
  "link",
  "progress",
  "secondary",
  "secondary-foreground",
  "muted",
  "muted-foreground",
  "accent",
  "accent-foreground",
  "destructive",
  "border",
  "input",
  "ring",
  "sidebar",
  "sidebar-foreground",
  "sidebar-primary",
  "sidebar-primary-foreground",
  "sidebar-accent",
  "sidebar-accent-foreground",
  "sidebar-border",
  "success",
  "warning",
  "status-review",
  "status-attention",
  "status-working",
  "status-idle",
  "status-unread",
  "bubble-user",
  "bubble-user-foreground",
  "ai-narrative",
  "ai-narrative-foreground",
  "ai-narrative-rule",
  "price-up",
  "price-down",
] as const;

function tokenSnapshot(): string {
  const tokens: Record<string, string | number> = {};
  for (const name of SNAPSHOT_TOKENS) tokens[name] = token(name);
  return JSON.stringify({ colorScheme: colorScheme(), tokens });
}

const switchOn = signal(false);

/** Prints the color a control gives its icons, so the test can see it follow the control's variant. */
function ForegroundProbe() {
  const foreground = Foreground();
  return <Text testID="foreground-probe">{foreground()}</Text>;
}
const tab = signal("a");
const radio = signal("a");

mount(() => (
  <View testID="theme-root" class={`flex-1 gap-3 bg-background p-4 ${uiFont("zh-Hans")}`}>
    <Text>设置</Text>
    <View class={uiFont("zh-Hant")}>
      <Text>設定</Text>
    </View>
    <Text testID="token-snapshot">{tokenSnapshot()}</Text>

    <View class="flex-row flex-wrap gap-2">
      <Button testID="btn-default">Default</Button>
      <Button testID="btn-secondary" variant="secondary">Secondary</Button>
      <Button testID="btn-outline" variant="outline">Outline</Button>
      <Button testID="btn-ghost" variant="ghost">Ghost</Button>
      <Button testID="btn-destructive" variant="destructive">Destructive</Button>
      <Button testID="btn-link" variant="link">Link</Button>
      <Button testID="btn-sm" size="sm">Small</Button>
      <Button testID="btn-lg" size="lg">Large</Button>
    </View>

    <View class="flex-row flex-wrap gap-2">
      <Badge testID="badge-default">Default</Badge>
      <Badge testID="badge-secondary" variant="secondary">Secondary</Badge>
      <Badge testID="badge-outline" variant="outline">Outline</Badge>
      <Badge testID="badge-destructive" variant="destructive">Destructive</Badge>
      <Badge testID="badge-success" variant="success">Success</Badge>
      <Badge testID="badge-warning" variant="warning">Warning</Badge>
    </View>

    <Tabs value={tab()} onValueChange={(next) => tab.set(next)}>
      <TabsList testID="tabs" accessibilityLabel="Tabs">
        <TabsTrigger testID="tab-a" value="a">First</TabsTrigger>
        <TabsTrigger testID="tab-b" value="b">Second</TabsTrigger>
      </TabsList>
    </Tabs>

    <Switch testID="switch" checked={switchOn()} accessibilityLabel="Switch" onChange={(next) => switchOn.set(next)} />
    <Badge testID="badge-live">{switchOn() ? "Badge on" : "Badge off"}</Badge>
    <Button testID="btn-live" variant="outline">{switchOn() ? "Button on" : "Button off"}</Button>
    <Button testID="btn-send" variant={switchOn() ? "default" : "secondary"} accessibilityLabel="Send">
      <ForegroundProbe />
    </Button>

    <RadioGroup testID="radio-group" accessibilityLabel="Choices" value={radio()} onValueChange={(next) => radio.set(next)}>
      <RadioGroupItem testID="radio-a" value="a" label="Option A" />
      <RadioGroupItem testID="radio-b" value="b" label="Option B" />
    </RadioGroup>

    <Progress testID="progress-bar" value={60} label="Progress" valueText="60%" />

    <Card testID="card">
      <CardHeader>
        <CardTitle>Card</CardTitle>
      </CardHeader>
      <CardContent>
        <Input testID="cjk-input" accessibilityLabel="CJK" placeholder="CJK" />
      </CardContent>
    </Card>

    <Alert testID="alert-destructive" variant="destructive">
      <AlertTitle>Alert Title</AlertTitle>
      <AlertDescription>Alert description</AlertDescription>
    </Alert>
  </View>
));
