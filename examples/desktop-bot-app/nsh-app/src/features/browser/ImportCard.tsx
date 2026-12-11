import { cleanup, effect, signal, Text, untracked, View } from "nsh";
import type { BrowserImportSite, BrowserImportSourceId } from "../../../../src/bridge/domains/browser.ts";
import { formatNumber, t, tCount } from "../../i18n.ts";
import { Badge, Button, Checkbox, Icon, InputGroup, InputGroupAddon, InputGroupInput, Spinner, Tabs, TabsList, TabsTrigger } from "../../ui/index.ts";
import {
  defaultImportChoice,
  dismissImport,
  importGroups,
  importSignIns,
  importSites,
  importSourceSignal,
  holdImportCard,
  importSources,
} from "./state.ts";

/** Rows the card lists before "n more sites ›" opens the rest. */
const FIRST_ROWS = 8;

/**
 * The first import card (ADR-0073 D6, DESIGN.md §35): pick the browser to bring sign-ins from, find sites by name or
 * domain, then import the checked ones. Mail, banks and sign-in providers come first and start unchecked.
 */
export function ImportCard(props: { onDone?: () => void }) {
  cleanup(holdImportCard());
  const chosen = signal<ReadonlySet<string>>(new Set());
  const query = signal("");
  const showAll = signal(false);
  const running = signal(false);
  const outcome = signal<string | null>(null);
  const available = () => (importSources() ?? []).filter((source) => source.available);
  // The first available source is picked once the sources load; its sites start with the default choice.
  effect(() => {
    const first = available()[0]?.id ?? null;
    if (untracked(importSourceSignal) === null && first !== null) importSourceSignal.set(first);
  });
  effect(() => {
    const sites = importSites();
    if (sites !== undefined) untracked(() => chosen.set(defaultImportChoice(sites)));
  });
  const groups = () => importGroups(importSites() ?? [], query());
  const toggle = (domain: string, on: boolean) =>
    chosen.update((current) => {
      const next = new Set(current);
      if (on) next.add(domain);
      else next.delete(domain);
      return next;
    });
  const run = async () => {
    const source = untracked(importSourceSignal);
    if (source === null) return;
    running.set(true);
    const result = await importSignIns(source, [...untracked(chosen)]);
    running.set(false);
    if (result === null) return;
    if (result.refused) outcome.set(t("browser.import.refused"));
    else props.onDone?.();
  };
  const otherShown = () => (showAll() ? groups().other : groups().other.slice(0, FIRST_ROWS));
  return (
      <View testID="browser-import" class="w-full max-w-120 gap-4 rounded-xl border border-border bg-card p-5 shadow-sm">
        <View class="gap-1">
          <Text role="header" accessibilityLevel={2} class="font-serif text-xl text-foreground">{t("browser.import.title")}</Text>
          <Text class="text-sm text-muted-foreground">{t("browser.import.body")}</Text>
        </View>
        <If
          when={available().length > 0}
          else={
            <If when={importSources.loading()} else={<Text class="text-sm text-muted-foreground">{t("browser.import.noSource")}</Text>}>
              <Spinner />
            </If>
          }
        >
          <Tabs value={importSourceSignal() ?? undefined} onValueChange={(value) => importSourceSignal.set(value as BrowserImportSourceId)}>
            <TabsList testID="browser-import-source" accessibilityLabel={t("browser.import.source")} class="self-start">
              <Each of={available()} key={(source) => source.id}>
                {(source) => <TabsTrigger value={source().id} testID={`browser-import-source-${source().id}`}>{source().name}</TabsTrigger>}
              </Each>
            </TabsList>
          </Tabs>
          <InputGroup testID="browser-import-search" class="h-9 flex-row items-center">
            <InputGroupAddon align="inline-start">
              <Icon name="search" class="size-4 text-muted-foreground" />
            </InputGroupAddon>
            <InputGroupInput
              value={query()}
              placeholder={t("browser.import.search", { count: formatNumber(importSites()?.length ?? 0) })}
              accessibilityLabel={t("browser.import.searchLabel")}
              onChange={(e) => query.set(e.value)}
            />
          </InputGroup>
          <If when={!importSites.loading() || importSites() !== undefined} else={<Spinner />}>
            <View class="gap-3">
              <If when={groups().careful.length > 0}>
                <View class="gap-1.5">
                  <Text class="text-xs font-medium text-muted-foreground">{t("browser.import.careful")}</Text>
                  <Each of={groups().careful} key={(site) => site.domain}>
                    {(site) => <SiteRow site={site()} checked={chosen().has(site().domain)} onChange={(on) => toggle(site().domain, on)} />}
                  </Each>
                </View>
              </If>
              <If when={groups().other.length > 0}>
                <View class="gap-1.5">
                  <View class="flex-row items-center justify-between">
                    <Text class="text-xs font-medium text-muted-foreground">{t("browser.import.other")}</Text>
                    <Button
                      variant="link"
                      size="xs"
                      testID="browser-import-none"
                      onPress={() => chosen.update((current) => new Set([...current].filter((domain) => !groups().other.some((site) => site.domain === domain))))}
                    >
                      {t("browser.import.selectNone")}
                    </Button>
                  </View>
                  <Each of={otherShown()} key={(site) => site.domain}>
                    {(site) => <SiteRow site={site()} checked={chosen().has(site().domain)} onChange={(on) => toggle(site().domain, on)} />}
                  </Each>
                  <If when={!showAll() && groups().other.length > FIRST_ROWS}>
                    <Button variant="link" size="xs" class="self-start" testID="browser-import-more" onPress={() => showAll.set(true)}>
                      {tCount("browser.import.more", groups().other.length - FIRST_ROWS)}
                    </Button>
                  </If>
                </View>
              </If>
              <If when={groups().careful.length + groups().other.length === 0}>
                <Text class="text-sm text-muted-foreground">{t("browser.import.noMatch")}</Text>
              </If>
            </View>
          </If>
          <View class="flex-row items-center gap-2">
            <Icon name="key-round" class="size-4 shrink-0 text-muted-foreground" />
            <Text class="min-w-0 flex-1 text-xs text-muted-foreground">{t("browser.import.keychain")}</Text>
          </View>
        </If>
        <If when={outcome()}>{(message) => <Text class="text-sm text-destructive">{message()}</Text>}</If>
        <View class="flex-row justify-end gap-2">
          <Button variant="ghost" testID="browser-import-not-now" onPress={() => void dismissImport().then(() => props.onDone?.())}>
            {t("browser.import.notNow")}
          </Button>
          <Button testID="browser-import-run" disabled={chosen().size === 0 || running()} onPress={() => void run()}>
            {tCount("browser.import.run", chosen().size)}
          </Button>
        </View>
      </View>
  );
}

function SiteRow(props: { site: BrowserImportSite; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <View testID={`browser-import-site-${props.site.domain}`} class="h-8 flex-row items-center gap-2">
      <Checkbox checked={props.checked} accessibilityLabel={props.site.name} onChange={props.onChange} />
      <Text class="min-w-0 shrink text-sm text-foreground line-clamp-1">{props.site.name}</Text>
      <If when={props.site.name !== props.site.domain}>
        <Text class="min-w-0 flex-1 text-xs text-muted-foreground line-clamp-1">{props.site.domain}</Text>
      </If>
      <If when={props.site.category}>
        {(category) => <Badge variant="warning" class="self-center">{t(`browser.import.category.${category()}`)}</Badge>}
      </If>
    </View>
  );
}
