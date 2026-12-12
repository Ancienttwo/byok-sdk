import { signal, Text, View } from "nsh";
import { t } from "../../i18n.ts";
import { bridge, toBridgeCallError } from "../../bridge.ts";
import { botName } from "../../store.ts";
import type { StandingRule } from "../../../../src/host/store/types.ts";
import { Button, Icon } from "../../ui/index.ts";
import { Row, Section, settingsLook } from "./SettingsLayout.tsx";

const rules = signal<readonly StandingRule[] | null>(null);
const busy = signal<string | null>(null);
const failure = signal<string | null>(null);

async function reload(): Promise<void> {
  try {
    rules.set(await bridge.call("rules.list", undefined));
  } catch (error) {
    failure.set(toBridgeCallError(error).message);
  }
}

async function remove(id: string): Promise<void> {
  if (busy() !== null) return;
  busy.set(id);
  failure.set(null);
  try {
    await bridge.call("rules.remove", { id });
  } catch (error) {
    failure.set(toBridgeCallError(error).message);
  } finally {
    busy.set(null);
    await reload();
  }
}

/**
 * Settings › What Bots can do › Always approved (ADR-0084): the kinds of action the owner said to approve from now on,
 * each with the Bot it covers and a remove button. Only the owner adds one, from a card's Always confirm; nothing shows
 * until there is one.
 */
export function StandingRules() {
  void reload();
  return (
    <If when={(rules() ?? []).length > 0 || failure() !== null}>
      <Section testID="standing-rules" title={t("rules.title")}>
        <View class={settingsLook.group}>
          <Each of={[...(rules() ?? [])]} key={(rule) => rule.id}>
            {(rule) => (
              <Row
                testID={`standing-rule-${rule().id}`}
                label={rule().action}
                status={rule().botId === null ? t("rules.everyBot") : botName(rule().botId!) ?? rule().botId!}
              >
                <Button
                  testID={`standing-rule-${rule().id}-remove`}
                  variant="ghost"
                  size="icon-sm"
                  loading={busy() === rule().id}
                  disabled={busy() !== null}
                  accessibilityLabel={t("rules.remove", { action: rule().action })}
                  onPress={() => void remove(rule().id)}
                >
                  <Icon name="trash-2" />
                </Button>
              </Row>
            )}
          </Each>
        </View>
        <If when={failure()}>
          {(message) => <View role="alert" testID="standing-rules-error"><Text class="text-xs text-destructive">{message()}</Text></View>}
        </If>
      </Section>
    </If>
  );
}
