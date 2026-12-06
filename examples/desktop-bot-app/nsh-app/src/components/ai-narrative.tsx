import { Text, View } from "nsh";
import { t } from "../i18n.ts";
import { MarkdownView } from "./markdown-view.tsx";
import { cn } from "../ui/index.ts";

/** A callout's tone. Each one but `neutral` has a symbol, so the tone never depends on color alone. */
export type AiNarrativeTone = "info" | "caution" | "neutral";

const TONE_SYMBOLS: Readonly<Record<AiNarrativeTone, { symbol: string; class: string } | null>> = {
  info: { symbol: "ⓘ", class: "text-ai-narrative-foreground" },
  caution: { symbol: "▲", class: "text-warning" },
  neutral: null,
};

export interface AiNarrativeProps {
  /** Model-written Markdown (ADR-056 D11): drawn without HTML, images or links. */
  markdown: string;
  /** A callout's title, drawn after its tone symbol. */
  title?: string;
  tone?: AiNarrativeTone;
  /** The titles of the blocks the text cites, listed under it. */
  sources?: readonly string[];
  testID?: string;
}

/**
 * Model-written text in a report (ADR-056 D8 invariant 1, DESIGN.md §22): `ai-narrative` with a left
 * `ai-narrative-rule`, apart from the verified data blocks, and always labelled "AI interpretation": text and symbol
 * on screen, and the name of its group for a screen reader. The only component that reads the `ai-narrative*` tokens (ADR-056 D9).
 */
export function AiNarrative(props: AiNarrativeProps) {
  const tone = () => (props.tone === undefined ? null : TONE_SYMBOLS[props.tone]);
  return (
    <View
      testID={props.testID}
      role="group"
      accessibilityLabel={t("report.aiLabel")}
      class="bg-ai-narrative border-l-2 border-ai-narrative-rule px-3 py-2 gap-1.5"
    >
      {/* A screen reader hears the label as the group's name, so the row is for the eye only. */}
      <View accessibilityElementsHidden class="flex-row items-center gap-1">
        <Text class="text-xs text-ai-narrative-rule">✦</Text>
        <Text class="text-xs font-semibold text-ai-narrative-foreground">{t("report.aiLabel")}</Text>
      </View>
      <If when={props.title}>
        {(title) => (
          <View class="flex-row items-start gap-1.5">
            <If when={tone()}>
              {(mark) => (
                <Text accessible accessibilityLabel={t(`report.tone.${props.tone}`)} class={cn("text-sm", mark().class)}>
                  {mark().symbol}
                </Text>
              )}
            </If>
            <Text role="header" accessibilityLevel={4} class="flex-1 text-sm font-semibold text-ai-narrative-foreground">
              {title()}
            </Text>
          </View>
        )}
      </If>
      <MarkdownView markdown={props.markdown} inert selectable class="text-sm text-ai-narrative-foreground" />
      <If when={(props.sources?.length ?? 0) > 0}>
        <Text class="text-xs text-ai-narrative-foreground">{t("report.sources", { blocks: (props.sources ?? []).join(t("report.listSeparator")) })}</Text>
      </If>
    </View>
  );
}

/**
 * The same look on paper (ADR-056 D18): the print document's `.ai` block, its `.ai-label` and its `✦` (`.ai-mark`), from
 * the `ai-narrative*` tokens as `paperTokensCss()` declares them. Here, like `AiNarrative`, so the tokens have one reader.
 */
export const AI_NARRATIVE_PRINT_CSS = [
  ".ai{margin:12px 0;padding:8px 12px;background:var(--ai-narrative);color:var(--ai-narrative-foreground);border-left:2px solid var(--ai-narrative-rule);break-inside:avoid;-webkit-print-color-adjust:exact;print-color-adjust:exact}",
  ".ai-label{font-size:11px;font-weight:600}.ai-mark{color:var(--ai-narrative-rule)}",
].join("");
