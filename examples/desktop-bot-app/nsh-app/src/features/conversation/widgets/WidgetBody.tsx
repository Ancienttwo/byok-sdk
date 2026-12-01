import { Scroll, Text, View } from "nsh";
import type { BasePropsMap, Block, LinkValue, Variant } from "../../../../../src/widgets/spec.ts";
import { t } from "../../../i18n.ts";
import { openAllowedExternalUrl, parseAllowedExternalUrl } from "../../../links.ts";
import { Badge, cx, LinkText, MarkdownView, Progress, Surface, Tab, Tabs } from "../../../ui/index.ts";
import { isBlock, metaText, TONES, type Content } from "./catalog.ts";
import { blockTable, deltaText, formatValue, progressText } from "./data.ts";
import { DataTable } from "./DataTable.tsx";

type Props<K extends keyof BasePropsMap> = { value: BasePropsMap[K] };

const SENTIMENTS = { positive: "positive", negative: "negative", neutral: "default" } as const;

function ToneBadge(props: { label: string; variant: Variant }) {
  return <Badge variant={TONES[props.variant].badge} symbol={TONES[props.variant].symbol} label={props.label} />;
}

const toned = (text: string, variant: Variant) => [TONES[variant].symbol, text].filter(Boolean).join(" ");

function Detail(props: { text?: string }) {
  return (
    <If when={props.text}>
      <Text class="text-xs text-muted-foreground">{props.text}</Text>
    </If>
  );
}

function KeyValueBody(props: Props<"key_value">) {
  return (
    <Each of={props.value.rows} key="index">
      {(row) => {
        const variant = () => row().variant ?? "default";
        return (
          <View class="flex-row gap-3">
            <Text class="flex-1 text-sm text-muted-foreground">{row().label}</Text>
            <Text class={cx("flex-1 text-right text-sm tabular-nums", TONES[variant()].text)}>
              {toned(formatValue(row().value), variant())}
            </Text>
          </View>
        );
      }}
    </Each>
  );
}

function ListBody(props: Props<"list">) {
  return (
    <View role="list" class="gap-2">
      <Each of={props.value.items} key="index">
        {(item) => (
          <View class="items-start gap-1 border-b border-border pb-2">
            <Text class="text-sm font-medium text-foreground">{item().title}</Text>
            <Detail text={item().detail} />
            <If when={item().status}>
              {(status) => <ToneBadge label={status().label} variant={status().variant} />}
            </If>
          </View>
        )}
      </Each>
    </View>
  );
}

function BadgeBody(props: Props<"badge">) {
  return (
    <View class="flex-row flex-wrap gap-2">
      <Each of={props.value.items} key="index">
        {(item) => <ToneBadge label={item().label} variant={item().variant} />}
      </Each>
    </View>
  );
}

function StatusBody(props: Props<"status">) {
  return (
    <View class="gap-1">
      <Text class={cx("text-sm font-medium", TONES[props.value.variant].text)}>
        {toned(props.value.label, props.value.variant)}
      </Text>
      <Detail text={props.value.detail} />
    </View>
  );
}

function ProgressBody(props: Props<"progress">) {
  return (
    <View class="gap-1">
      <Progress label={props.value.label} value={props.value.value} valueText={progressText(props.value.value)} />
      <Detail text={props.value.detail} />
    </View>
  );
}

function MetricTilesBody(props: Props<"metric_tiles">) {
  return (
    <View class="flex-row flex-wrap gap-2">
      <Each of={props.value.tiles} key="index">
        {(tile) => (
          <Surface tone="muted" class="min-w-32 flex-1 items-start gap-1 p-3">
            <Text class="text-xs text-muted-foreground">{tile().label}</Text>
            <Text class="text-lg font-semibold text-foreground tabular-nums">{tile().value}</Text>
            <If when={tile().delta}>
              {(delta) => <ToneBadge label={deltaText(delta())} variant={SENTIMENTS[delta().sentiment ?? "neutral"]} />}
            </If>
            <Detail text={tile().vs} />
          </Surface>
        )}
      </Each>
    </View>
  );
}

/** A link control only for a URL that `links.ts` allows. A refused URL is plain text (ADR-053 D8). */
function LinkRow(props: { link: LinkValue; allowedOrigins: readonly string[] }) {
  return (
    <If
      when={parseAllowedExternalUrl(props.link.url, props.allowedOrigins)}
      else={
        <View>
          <Text class="text-sm text-foreground">{props.link.label}</Text>
          <Text class="text-xs text-muted-foreground truncate">{props.link.url}</Text>
        </View>
      }
    >
      {(href) => (
        <View class="items-start">
          <LinkText
            label={props.link.label}
            href={href()}
            onOpen={(target) => void openAllowedExternalUrl(target, props.allowedOrigins)}
          />
        </View>
      )}
    </If>
  );
}

function LinkBody(props: Props<"link"> & { allowedOrigins: readonly string[] }) {
  return (
    <Each of={props.value.links} key="index">
      {(link) => <LinkRow link={link()} allowedOrigins={props.allowedOrigins} />}
    </Each>
  );
}

/** The component of one block never changes while it is mounted, so the branch is chosen once. */
function BlockBody(props: { block: Block; allowedOrigins: readonly string[] }) {
  switch (props.block.component) {
    case "text":
      return <MarkdownView markdown={props.block.props.markdown} inert selectable />;
    case "key_value":
      return <KeyValueBody value={props.block.props} />;
    case "table":
      return <DataTable table={blockTable(props.block)} />;
    case "list":
      return <ListBody value={props.block.props} />;
    case "badge":
      return <BadgeBody value={props.block.props} />;
    case "status":
      return <StatusBody value={props.block.props} />;
    case "progress":
      return <ProgressBody value={props.block.props} />;
    case "metric_tiles":
      return <MetricTilesBody value={props.block.props} />;
    case "link":
      return <LinkBody value={props.block.props} allowedOrigins={props.allowedOrigins} />;
  }
}

export interface WidgetBodyProps {
  content: Content;
  tab: number;
  onTabChange: (tab: number) => void;
  allowedOrigins: readonly string[];
}

function TabsBody(props: Omit<WidgetBodyProps, "content"> & Props<"tabs">) {
  // A newer rev can have fewer tabs than the one the reader chose.
  const selected = () => Math.min(props.tab, props.value.tabs.length - 1);
  const blocks = () =>
    (props.value.tabs[selected()]?.blocks ?? []).map((block, index) => ({ key: `${selected()}:${index}:${block.component}`, block }));
  return (
    <View class="gap-3">
      <Scroll horizontal>
        <Tabs accessibilityLabel={props.value.title || t("widget.component.tabs")}>
          <Each of={props.value.tabs} key="index">
            {(tab, index) => (
              <Tab selected={selected() === index()} onPress={() => props.onTabChange(index())}>
                {tab().label}
              </Tab>
            )}
          </Each>
        </Tabs>
      </Scroll>
      <Each of={blocks()} key={(entry) => entry.key}>
        {(entry) => (
          <If
            when={isBlock(entry().block.component)}
            else={<Text class="text-sm text-foreground">{t("widget.unsupportedBlock", { component: entry().block.component })}</Text>}
          >
            <View class="gap-1">
              <If when={entry().block.props.title}>
                <Text role="header" accessibilityLevel={3} class="text-xs font-semibold text-foreground">
                  {entry().block.props.title}
                </Text>
              </If>
              <Detail text={metaText(entry().block.props)} />
              <BlockBody block={entry().block} allowedOrigins={props.allowedOrigins} />
            </View>
          </If>
        )}
      </Each>
    </View>
  );
}

export function WidgetBody(props: WidgetBodyProps) {
  if (props.content.component === "tabs") {
    return (
      <TabsBody
        value={props.content.props}
        tab={props.tab}
        onTabChange={props.onTabChange}
        allowedOrigins={props.allowedOrigins}
      />
    );
  }
  return <BlockBody block={props.content} allowedOrigins={props.allowedOrigins} />;
}
