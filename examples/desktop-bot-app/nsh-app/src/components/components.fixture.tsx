import { mount, Text, token, View } from "nsh";
import { Bubble, HostStateBadge, MarkdownView } from "./index.ts";

/** The app components the components test measures, on the app's canvas. */
mount(() => (
  <View testID="components-root" class="flex-1 gap-3 bg-background p-4">
    <View class="flex-row flex-wrap gap-2">
      <HostStateBadge testID="host-starting" state={{ state: "starting", pid: 1 }} />
      <HostStateBadge testID="host-running" state={{ state: "running", pid: 1, activeWork: 2 }} />
      <HostStateBadge testID="host-restarting" state={{ state: "restarting", inMs: 1200, reason: "retry" }} />
      <HostStateBadge testID="host-stopped" state={{ state: "stopped", pid: 1, reason: "clean", storeRefused: false }} />
      <HostStateBadge testID="host-failed" state={{ state: "failed", reason: "exit 1" }} />
      <HostStateBadge testID="host-offline" state={null} />
    </View>
    <View class="items-end">
      <Bubble testID="user-bubble">User message</Bubble>
    </View>
    <Text testID="tokens">{JSON.stringify({ secondary: token("secondary"), secondaryForeground: token("secondary-foreground") })}</Text>
    <MarkdownView testID="cjk-markdown" markdown="中文测试" />
  </View>
));
