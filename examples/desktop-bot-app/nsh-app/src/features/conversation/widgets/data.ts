import type { BasePropsMap, Block } from "../../../../../src/widgets/spec.ts";
import { formatNumber, t } from "../../../i18n.ts";
import { NO_VALUE } from "../noValue.ts";
import { componentName, isBlock, type ActionContent, type Content } from "./catalog.ts";

type Value = string | number | null | undefined;
type ColumnType = BasePropsMap["table"]["columns"][number]["type"];
type Delta = NonNullable<BasePropsMap["metric_tiles"]["tiles"][number]["delta"]>;

export interface DataColumn {
  readonly label: string;
  readonly numeric?: boolean;
  /** Holds sentences or URLs. */
  readonly wide?: boolean;
}

/** A cell carries its column's layout, so a row never looks up a column that a newer rev removed. */
export interface DataCell {
  readonly text: string;
  readonly numeric?: boolean;
  readonly wide?: boolean;
  /**
   * The number the text shows, for CSV export: unscaled (an amount in ones of its currency) and a percent as a
   * percentage. Only a cell that shows one figure has it; a change or a qualified cell stays text.
   */
  readonly value?: number;
}

/** A cell's text, or its text and the number it shows. */
export type DataCellInput = string | { readonly text: string; readonly value?: number };

export interface DataTableModel {
  readonly title: string;
  readonly header: readonly DataCell[];
  readonly rows: readonly (readonly DataCell[])[];
}

/**
 * Keeps every digit: a number needs at most 17, and `Intl` rounds to three decimals by default. A `percent` is already
 * a percentage (Q11). A missing value shows as nothing (ADR-056 O7).
 */
export function formatValue(value: Value, type: ColumnType = "text"): string {
  if (value === null || value === undefined) return NO_VALUE;
  if (typeof value === "string") return value;
  const number = formatNumber(value, { maximumSignificantDigits: 17 });
  return type === "percent" ? `${number}%` : number;
}

export const progressText = (value: number | undefined) =>
  value === undefined ? t("widget.inProgress") : formatValue(value, "percent");

const DIRECTIONS = { up: "▲ +", down: "▼ −", flat: "• " } as const;

/** The direction sets the sign, whatever the sign of the value (Q12). */
export function deltaText(delta: Delta): string {
  const value = formatValue(Math.abs(delta.value), delta.unit === "percent" ? "percent" : "number");
  return DIRECTIONS[delta.direction] + (delta.unit === "pp" ? t("widget.points", { value }) : value);
}

/** The one builder of Data tables, for widgets and finance items alike. */
export function dataTable(title: string, columns: readonly DataColumn[], rows: readonly (readonly DataCellInput[])[]): DataTableModel {
  return {
    title,
    header: columns.map(({ label, ...layout }) => ({ ...layout, text: label })),
    rows: rows.map((row) =>
      row.map((cell, index) => ({
        numeric: columns[index]?.numeric,
        wide: columns[index]?.wide,
        ...(typeof cell === "string" ? { text: cell } : cell),
      })),
    ),
  };
}

const table = dataTable;

/** A widget value with its number, when it is one. */
const valueCell = (value: Value, type: ColumnType = "text"): DataCellInput =>
  typeof value === "number" ? { text: formatValue(value, type), value } : formatValue(value, type);

const column = (name: string, layout: Omit<DataColumn, "label"> = {}): DataColumn => ({ ...layout, label: t(`widget.column.${name}`) });
const tone = (variant: string) => t(`widget.tone.${variant}`);

export function blockTable(block: Block): DataTableModel {
  const title = block.props.title || componentName(block.component);
  switch (block.component) {
    case "text":
      return table(title, [column("text", { wide: true })], [[block.props.markdown]]);
    case "key_value":
      return table(title, [column("label"), column("value", { wide: true })], block.props.rows.map((row) => [row.label, valueCell(row.value)]));
    case "table": {
      const { columns, rows } = block.props;
      return table(
        title,
        columns.map(({ label, type }) => ({ label, numeric: type === "number" || type === "percent" })),
        // A row may leave a column out, and a key such as `constructor` must not read an inherited member.
        rows.map((row) => columns.map(({ key, type }) => valueCell(Object.hasOwn(row, key) ? row[key] : null, type))),
      );
    }
    case "list":
      return table(
        title,
        [column("item"), column("detail", { wide: true }), column("status")],
        block.props.items.map((item) => [item.title, formatValue(item.detail), formatValue(item.status?.label)]),
      );
    case "badge":
      return table(title, [column("label"), column("tone")], block.props.items.map((item) => [item.label, tone(item.variant)]));
    case "status":
      return table(
        title,
        [column("status"), column("detail", { wide: true }), column("tone")],
        [[block.props.label, formatValue(block.props.detail), tone(block.props.variant)]],
      );
    case "progress":
      return table(
        title,
        [column("label"), column("progress", { numeric: true }), column("detail", { wide: true })],
        [[block.props.label, progressText(block.props.value), formatValue(block.props.detail)]],
      );
    case "metric_tiles":
      return table(
        title,
        [column("label"), column("value", { numeric: true }), column("change", { numeric: true }), column("comparison")],
        block.props.tiles.map((tile) => [
          tile.label,
          tile.value,
          tile.delta === undefined ? formatValue(null) : deltaText(tile.delta),
          formatValue(tile.vs),
        ]),
      );
    case "link":
      return table(title, [column("label"), column("address", { wide: true })], block.props.links.map((link) => [link.label, link.url]));
  }
}

const yesNo = (value: boolean | undefined) => t(value ? "common.yes" : "common.no");

/** What the spec asks and offers. The reader's draft is not part of it. */
function actionTable(content: ActionContent): DataTableModel {
  const title = content.props.title || componentName(content.component);
  switch (content.component) {
    case "choice": {
      const { prompt, options } = content.props;
      return table(title, [column("prompt", { wide: true }), column("option", { wide: true })], options.map((option) => [prompt, option.label]));
    }
    case "form":
      return table(
        title,
        [column("field", { wide: true }), column("options", { wide: true }), column("required"), column("default", { wide: true })],
        content.props.fields.map((field) =>
          field.type === "toggle"
            ? [field.label, `${yesNo(true)}\n${yesNo(false)}`, formatValue(null), yesNo(field.default)]
            : [
                field.label,
                field.options.map((option) => option.label).join("\n"),
                yesNo(field.required),
                formatValue(field.options.find((option) => option.value === field.default)?.label),
              ],
        ),
      );
    case "confirm_action":
      return table(title, [column("action"), column("description", { wide: true })], [[content.props.action.label, content.props.description]]);
  }
}

/** The Data tables of one item: one, or one for each block of a `tabs` item. Built apart from the card. */
export function dataTables(content: Content): readonly DataTableModel[] {
  switch (content.component) {
    case "choice":
    case "form":
    case "confirm_action":
      return [actionTable(content)];
    case "tabs":
      return content.props.tabs.flatMap((tab) =>
        tab.blocks.filter((block) => isBlock(block.component)).map((block) => {
          const model = blockTable(block);
          return { ...model, title: t("widget.tabTable", { tab: tab.label, title: model.title }) };
        }),
      );
    default:
      return [blockTable(content)];
  }
}
