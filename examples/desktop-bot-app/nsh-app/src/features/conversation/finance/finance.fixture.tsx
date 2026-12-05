import { ErrorBoundary, mount, Scroll, signal, Text, View } from "nsh";
import type { RoleLocale } from "../../../../../src/host/conversation/catalog.ts";
import { FINANCE_BODY_HEIGHTS, FinanceBody } from "./FinanceBody.tsx";
import { FINANCE_FIXTURES, financeFixture } from "./goldens.ts";
import { Button } from "../../../ui/index.ts";
import { type PriceConvention } from "../../../components/index.ts";

/** Test entry: one finance fixture at a time, in the locale, price convention and link allowlist that the buttons set. */
const ALLOWED = ["https://www.hkexnews.hk"];
const LOCALES: readonly RoleLocale[] = ["en", "zh-Hans", "zh-Hant"];
const CONVENTIONS: readonly (PriceConvention | "locale")[] = ["locale", "green_up", "red_up"];

const selected = signal("");
const locale = signal<RoleLocale>("en");
const convention = signal<PriceConvention | "locale">("locale");
const allowed = signal(false);
const expanded = signal(0);

/** Remounted for each choice, as a new rev remounts a card's body. */
function Stage(props: { name: string }) {
  const item = financeFixture(props.name);
  const override = convention();
  return (
    <ErrorBoundary fallback={<Text testID="finance-failed">The drawing failed.</Text>}>
      <Scroll testID="finance-body" class={FINANCE_BODY_HEIGHTS[item.component]} contentClass="gap-2">
        <FinanceBody
          item={item}
          locale={locale()}
          priceConvention={override === "locale" ? undefined : override}
          allowedOrigins={allowed() ? ALLOWED : []}
          onExpand={() => expanded.update((count) => count + 1)}
        />
      </Scroll>
    </ErrorBoundary>
  );
}

mount(() => (
  <View class="flex-1 bg-background p-4 gap-3">
    <View class="flex-row flex-wrap gap-1">
      <Each of={LOCALES}>
        {(each) => <Button testID={`locale-${each()}`} size="sm" onPress={() => locale.set(each())}>{each()}</Button>}
      </Each>
      <Each of={CONVENTIONS}>
        {(each) => <Button testID={`convention-${each()}`} size="sm" onPress={() => convention.set(each())}>{each()}</Button>}
      </Each>
      <Button testID="links-allowed" size="sm" onPress={() => allowed.set(true)}>Allow links</Button>
      <Each of={FINANCE_FIXTURES}>
        {(name) => (
          <Button testID={`show-${name()}`} size="sm" variant="ghost" onPress={() => selected.set(name())}>
            {name()}
          </Button>
        )}
      </Each>
    </View>
    <Text testID="expanded">{`expanded ${expanded()}`}</Text>
    <View class="w-full max-w-3xl">
      <Each of={selected() === "" ? [] : [`${selected()}|${locale()}|${convention()}|${allowed()}`]}>
        {() => <Stage name={selected()} />}
      </Each>
    </View>
  </View>
));
