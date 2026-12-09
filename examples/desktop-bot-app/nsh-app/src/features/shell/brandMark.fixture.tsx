import { colorScheme, mount, Text, View } from "nsh";
import lightMark from "../../../assets/icons/sun.svg";
import darkMark from "../../../assets/icons/moon.svg";
import { brandMarkSource, ShellSidebar } from "./ShellSidebar.tsx";

const MARK_BOTH = { light: lightMark, dark: darkMark } as const;
const MARK_LIGHT_ONLY = { light: lightMark } as const;

/**
 * Test entry (#2985): renders `ShellSidebar` with a light+dark brand mark inside a sidebar-width column,
 * plus reports which asset `brandMarkSource` resolves for light/dark and light-only marks.
 */
mount(() => (
  <View class="flex-1 bg-background">
    <View class="w-60 flex-1">
      <ShellSidebar appMenu={() => []} mark={MARK_BOTH} />
    </View>
    <Text testID="mark-snapshot">
      {JSON.stringify({
        scheme: colorScheme(),
        bothIsDark: brandMarkSource(MARK_BOTH, colorScheme()) === darkMark,
        bothIsLight: brandMarkSource(MARK_BOTH, colorScheme()) === lightMark,
        lightOnlyIsLight: brandMarkSource(MARK_LIGHT_ONLY, colorScheme()) === lightMark,
      })}
    </Text>
  </View>
));
