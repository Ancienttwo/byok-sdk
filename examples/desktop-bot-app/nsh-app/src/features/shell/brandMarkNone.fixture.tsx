import { mount, View } from "nsh";
import brandUi from "../../../brand/ui.ts";
import { ShellSidebar } from "./ShellSidebar.tsx";

Object.assign(brandUi, { mark: undefined });

/**
 * Test entry (#2985, R6): clears `brand/ui.ts` `mark` and renders `ShellSidebar` through that boundary so the
 * unmarked sidebar row stays verified even on a fork that configures a brand mark.
 */
mount(() => (
  <View class="flex-1 bg-background">
    <View class="w-60 flex-1">
      <ShellSidebar appMenu={() => []} />
    </View>
  </View>
));
