import { cleanup, computed, type JSX, resource, signal, Text, View } from "nsh";
import type { CatalogCategory, CatalogEntryView, CatalogMissing, ToolsCatalogView } from "../../../../src/bridge/domains/tools.ts";
import { formatNumber, t } from "../../i18n.ts";
import { bridgeErrorText } from "../../statusCopy.ts";
import { addCatalogTool, readToolsCatalog } from "../../store.ts";
import { Badge, Button, cn, Icon, type IconName, Input, SERIF, Spinner } from "../../ui/index.ts";

/** How long an entry counts as new on the 新上架 shelf. */
export const NEW_FOR_DAYS = 30;

type Filter = "all" | "added" | "notAdded";
const FILTERS: readonly Filter[] = ["all", "added", "notAdded"];

const CATEGORY_ICON: Readonly<Record<CatalogCategory, IconName>> = {
  docs: "file-text",
  data: "layout-grid",
  design: "palette",
  web: "globe",
  finance: "activity",
  writing: "pencil",
  calendar: "mail",
  chat: "message-square",
  code: "hash",
};
const CATEGORY_ORDER: readonly CatalogCategory[] = ["docs", "data", "design", "web", "finance", "writing", "calendar", "chat", "code"];

const title = (entry: CatalogEntryView) => t(`tools.catalog.item.${entry.id}.title`);
const description = (entry: CatalogEntryView) => t(`tools.catalog.item.${entry.id}.description`);
const publisher = (entry: CatalogEntryView) => t(`tools.catalog.publisher.${entry.publisher}`);

/** What a card still needs, in words: "LibreOffice、Python 组件 pypdf". */
function missingText(missing: readonly CatalogMissing[]): string {
  return missing
    .map((item) => (item.kind === "program" ? t(`tools.catalog.program.${item.name}`) : t("tools.catalog.pythonPackage", { name: item.name })))
    .join(t("tools.import.separator"));
}

/** An entry the catalog took in within {@link NEW_FOR_DAYS} days of `now`. */
export function isNew(entry: CatalogEntryView, now: number): boolean {
  const added = Date.parse(`${entry.addedOn}T00:00:00Z`);
  return Number.isFinite(added) && now - added <= NEW_FOR_DAYS * 86_400_000;
}

/** A small drawing of what the entry works on, so a shelf reads at a glance (board P-Tools). Decorative. */
function Preview(props: { category: CatalogCategory }) {
  const line = "h-1.5 rounded-full bg-muted-foreground/25";
  return (
    <View accessibilityElementsHidden class="h-20 items-center justify-end bg-muted px-5 pt-3">
      <View class="w-full flex-1 rounded-t-lg border border-b-0 border-border bg-card px-4 pt-3 gap-2">
        {props.category === "design" ? (
          <View class="flex-row gap-2 pt-1">
            <View class="size-6 rounded-full bg-primary" />
            <View class="size-6 rounded-full bg-success" />
            <View class="size-6 rounded-full bg-warning" />
            <View class="size-6 rounded-full bg-muted-foreground/40" />
          </View>
        ) : props.category === "data" ? (
          <View class="gap-1 pt-0.5">
            <Each of={[0, 1, 2]} key={(row) => row}>
              {(row) => (
                <View class="flex-row gap-1">
                  <Each of={[0, 1, 2, 3]} key={(cell) => cell}>
                    {(cell) => (
                      <View class={cn("h-3 flex-1 rounded-sm", row() === 0 ? "bg-primary/40" : cell() === 3 ? "bg-success/40" : "bg-muted-foreground/20")} />
                    )}
                  </Each>
                </View>
              )}
            </Each>
          </View>
        ) : props.category === "writing" ? (
          <View class="gap-2">
            <View class="h-2 w-3/5 rounded-full bg-foreground/60" />
            <View class={cn(line, "w-full")} />
            <View class={cn(line, "w-4/5")} />
            <View class="flex-row gap-1.5">
              <View class="h-1.5 w-8 rounded-full bg-primary/60" />
              <View class="h-1.5 w-10 rounded-full bg-primary/60" />
            </View>
          </View>
        ) : props.category === "calendar" ? (
          <View class="gap-2">
            <View class="flex-row items-center gap-2">
              <View class="size-4 rounded-full bg-primary/50" />
              <View class="h-2 w-2/5 rounded-full bg-foreground/60" />
            </View>
            <View class={cn(line, "w-full")} />
            <View class={cn(line, "w-3/4")} />
          </View>
        ) : (
          <View class="gap-2">
            <View class="h-2 w-1/2 rounded-full bg-foreground/60" />
            <View class={cn(line, "w-full")} />
            <View class={cn(line, "w-full")} />
            <View class={cn(line, "w-2/3")} />
          </View>
        )}
      </View>
    </View>
  );
}

function EntryCard(props: {
  entry: CatalogEntryView;
  busy: boolean;
  adding: boolean;
  error: string | null;
  onAdd: () => void;
}) {
  const id = () => props.entry.id;
  return (
    <View testID={`tools-catalog-${id()}`} class="w-56 overflow-hidden rounded-xl border border-border bg-card">
      <Preview category={props.entry.category} />
      <View class="flex-1 gap-1.5 p-4">
        <View class="flex-row items-center gap-1.5">
          <Text role="header" accessibilityLevel={3} class={`${SERIF} shrink text-base font-semibold text-foreground line-clamp-1`}>
            {title(props.entry)}
          </Text>
          <If when={props.entry.verified}>
            <Icon name="badge-check" class="size-4 text-primary" accessibilityLabel={t("tools.catalog.verified")} />
          </If>
        </View>
        <Text class="text-xs text-muted-foreground">{publisher(props.entry)}</Text>
        <Text class="text-sm text-foreground line-clamp-2">{description(props.entry)}</Text>
        <View class="mt-2 flex-row items-center justify-between gap-2">
          <Badge variant="secondary">
            <Icon name={CATEGORY_ICON[props.entry.category]} />
            {t(`tools.catalog.category.${props.entry.category}`)}
          </Badge>
          <If
            when={props.entry.status === "added"}
            else={props.entry.status === "needs_program" ? undefined : (
              <Button
                testID={`tools-catalog-${id()}-add`}
                variant="outline"
                size="sm"
                disabled={props.busy}
                accessibilityLabel={t("tools.catalog.addNamed", { name: title(props.entry) })}
                onPress={props.onAdd}
              >
                <If when={props.adding}>
                  <Spinner />
                </If>
                {t("tools.catalog.add")}
              </Button>
            )}
          >
            <View testID={`tools-catalog-${id()}-added`}>
              <Badge variant="success">
                <Icon name="check" />
                {t("tools.catalog.added")}
              </Badge>
            </View>
          </If>
        </View>
        <If when={props.entry.status === "needs_program"}>
          <View testID={`tools-catalog-${id()}-needs`}>
            <Text class="text-xs text-muted-foreground">{t("tools.catalog.needs", { items: missingText(props.entry.missing) })}</Text>
          </View>
        </If>
        <If when={props.error}>
          {(error) => (
            <View role="alert" testID={`tools-catalog-${id()}-error`}>
              <Text class="text-xs text-destructive">{error()}</Text>
            </View>
          )}
        </If>
      </View>
    </View>
  );
}

function Shelf(props: { testID: string; title: string; note: string; children: JSX.Element }) {
  return (
    <View testID={props.testID} class="gap-3">
      <View class="flex-row items-baseline gap-2">
        <Text role="header" accessibilityLevel={2} class={`${SERIF} text-sm font-semibold text-foreground`}>{props.title}</Text>
        <Text class="text-xs text-muted-foreground">{props.note}</Text>
      </View>
      <View class="flex-row flex-wrap gap-4">{props.children}</View>
    </View>
  );
}

/** Why an add did not happen, in words: the catalog's own refusals, then the skill library's. */
function refusalText(code: string, message: string): string {
  if (code === "catalog_download_failed" || code === "catalog_content_mismatch" || code === "catalog_needs_program" || code === "tool_already_added") {
    return t(`tools.catalog.refusal.${code}`);
  }
  return t("tools.catalog.refusal.other", { reason: message });
}

/**
 * Settings › Tools: the catalog this repository maintains (#2896, board P-Tools; owner 2026-12-08: our own catalog, no
 * made-up user counts). All / Added / Not added, a search over titles, descriptions and publishers, and category chips
 * for the categories the catalog has. With no filter it shows the 精选 shelf and the 新上架 shelf (entries from the last
 * {@link NEW_FOR_DAYS} days that are not featured); any filter shows one grid of what matches. Add downloads the entry,
 * checks it against the catalog and adds it to the skill library; a Bot then turns it on in its own settings. The owner
 * passes the library's revision, so a change made in the library below reads the catalog again.
 */
export function ToolsCatalog(props: { libraryRevision?: string; onAdded?: () => void; now?: () => number }) {
  // Read once the skill library is read, and again whenever it changes (a remove or a locate on this page), so Added
  // follows the library.
  const catalog = resource(() => props.libraryRevision ?? false, async () => await readToolsCatalog());
  const filter = signal<Filter>("all");
  const category = signal<CatalogCategory | null>(null);
  const query = signal("");
  const adding = signal<string | null>(null);
  const errors = signal<Readonly<Record<string, string>>>({});
  let mounted = true;
  cleanup(() => {
    mounted = false;
  });

  const entries = (): readonly CatalogEntryView[] => (catalog() as ToolsCatalogView | null | undefined)?.entries ?? [];
  const categories = computed(() => CATEGORY_ORDER.filter((value) => entries().some((entry) => entry.category === value)));
  const addedCount = () => entries().filter((entry) => entry.status === "added").length;
  const matches = computed(() => {
    const words = query().trim().toLocaleLowerCase();
    return entries().filter((entry) => {
      if (filter() === "added" && entry.status !== "added") return false;
      if (filter() === "notAdded" && entry.status === "added") return false;
      if (category() !== null && entry.category !== category()) return false;
      if (words === "") return true;
      return [title(entry), description(entry), publisher(entry)].some((text) => text.toLocaleLowerCase().includes(words));
    });
  });
  const browsing = () => filter() === "all" && category() === null && query().trim() === "";
  const now = () => props.now?.() ?? Date.now();
  const featured = () => entries().filter((entry) => entry.featured);
  const fresh = () => entries().filter((entry) => !entry.featured && isNew(entry, now()));

  const add = async (entry: CatalogEntryView) => {
    if (adding() !== null) return;
    adding.set(entry.id);
    errors.update(({ [entry.id]: _dropped, ...rest }) => rest);
    try {
      const result = await addCatalogTool(entry.id);
      if (!mounted) return;
      catalog.mutate({ entries: result.entries });
      if (result.ok) props.onAdded?.();
      else errors.update((current) => ({ ...current, [entry.id]: refusalText(result.code, result.message) }));
    } catch (error) {
      if (mounted) errors.update((current) => ({ ...current, [entry.id]: bridgeErrorText(error) }));
    } finally {
      if (mounted) adding.set(null);
    }
  };

  const card = (entry: () => CatalogEntryView) => (
    <EntryCard
      entry={entry()}
      busy={adding() !== null}
      adding={adding() === entry().id}
      error={errors()[entry().id] ?? null}
      onAdd={() => void add(entry())}
    />
  );

  return (
    <If when={entries().length > 0 || catalog.loading() || catalog.error() !== undefined}>
      <View testID="tools-catalog" class="gap-5">
        <View class="flex-row flex-wrap items-center gap-3">
          <View role="group" accessibilityLabel={t("tools.catalog.filter")} class="flex-row items-center gap-1 rounded-lg bg-muted p-1">
            <Each of={FILTERS} key={(value) => value}>
              {(value) => (
                <Button
                  testID={`tools-catalog-filter-${value()}`}
                  size="xs"
                  variant={filter() === value() ? "outline" : "ghost"}
                  selected={filter() === value()}
                  onPress={() => filter.set(value())}
                >
                  {value() === "added" && addedCount() > 0
                    ? t("tools.catalog.filter.addedCount", { count: formatNumber(addedCount()) })
                    : t(`tools.catalog.filter.${value()}`)}
                </Button>
              )}
            </Each>
          </View>
          <Input
            testID="tools-catalog-search"
            class="flex-1 min-w-56"
            placeholder={t("tools.catalog.search")}
            accessibilityLabel={t("tools.catalog.search")}
            value={query()}
            onChange={(event) => query.set(event.value)}
          />
        </View>
        <If when={categories().length > 1}>
          <View role="group" accessibilityLabel={t("tools.catalog.categories")} class="flex-row flex-wrap items-center gap-1.5">
            <Each of={categories()} key={(value) => value}>
              {(value) => (
                <Button
                  testID={`tools-catalog-category-${value()}`}
                  size="xs"
                  variant={category() === value() ? "default" : "ghost"}
                  selected={category() === value()}
                  onPress={() => category.update((current) => (current === value() ? null : value()))}
                  class="rounded-full px-3"
                >
                  <Icon name={CATEGORY_ICON[value()]} />
                  {t(`tools.catalog.category.${value()}`)}
                </Button>
              )}
            </Each>
          </View>
        </If>
        <If when={catalog.loading() && entries().length === 0}>
          <Spinner label={t("tools.catalog.loading")} />
        </If>
        <If when={catalog.error()}>
          {(error) => (
            <View role="alert" testID="tools-catalog-error" class="flex-row flex-wrap items-center gap-2">
              <Text class="text-xs text-destructive">{bridgeErrorText(error())}</Text>
              <Button variant="outline" size="xs" onPress={() => catalog.refetch()}>{t("common.retry")}</Button>
            </View>
          )}
        </If>
        <If
          when={browsing()}
          else={
            <If
              when={matches().length > 0}
              else={<Text testID="tools-catalog-none" class="text-sm text-muted-foreground">{t("tools.catalog.none")}</Text>}
            >
              <Shelf
                testID="tools-catalog-results"
                title={t("tools.catalog.results")}
                note={t("tools.catalog.resultsCount", { count: formatNumber(matches().length) })}
              >
                <Each of={matches()} key={(entry) => entry.id}>{card}</Each>
              </Shelf>
            </If>
          }
        >
          <If when={featured().length > 0}>
            <Shelf testID="tools-catalog-featured" title={t("tools.catalog.featured")} note={t("tools.catalog.featuredNote")}>
              <Each of={featured()} key={(entry) => entry.id}>{card}</Each>
            </Shelf>
          </If>
          <If when={fresh().length > 0}>
            <Shelf testID="tools-catalog-new" title={t("tools.catalog.new")} note={t("tools.catalog.newNote")}>
              <Each of={fresh()} key={(entry) => entry.id}>{card}</Each>
            </Shelf>
          </If>
        </If>
      </View>
    </If>
  );
}
