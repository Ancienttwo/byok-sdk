import { currentReadyAttempt } from '@byok-sdk/protocol/report-layout';
import type { BasePropsMap } from './spec.ts';
import type { ReportRecord } from '../host/store/types.ts';

const literal = (text: string) => text.replace(/[\r\n]+/g, ' ').replace(/[\\*`_~\[\]<>|]/g, '\\$&');

function tableMarkdown(props: BasePropsMap['table']): string {
  const cell = (value: string | number | null | undefined, type?: string) =>
    typeof value === 'number' && type === 'percent' ? `${value}%` : literal(String(value ?? ''));
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`;
  return [
    line(props.columns.map(column => cell(column.label))),
    line(props.columns.map(() => '---')),
    ...props.rows.map(row => line(props.columns.map(column =>
      cell(Object.hasOwn(row, column.key) ? row[column.key] : undefined, column.type)))),
  ].join('\n');
}

/**
 * A report as Markdown (Notion pages, 飞书 and 钉钉 documents): the stored report layout and its pinned table data,
 * without reading a renderer snapshot.
 */
export function reportMarkdown(report: Pick<ReportRecord, 'payload' | 'items'>): { title: string; markdown: string } {
  const { spec, blocks } = report.payload;
  const elements = new Map(spec.elements.map(element => [element.id, element]));
  const copies = new Map(report.items.map(copy => [copy.ref, copy.item]));
  const sections: string[] = [];
  const walk = (id: string, level: number) => {
    const node = elements.get(id)!;
    const heading = '#'.repeat(Math.min(level, 4));
    switch (node.type) {
      case 'report_root':
        if (node.props.subtitle) sections.push(literal(node.props.subtitle));
        break;
      case 'section':
        sections.push(`${heading} ${literal(node.props.heading)}`);
        if (node.props.description) sections.push(literal(node.props.description));
        level++;
        break;
      case 'tab_panel':
        sections.push(`${heading} ${literal(node.props.label)}`);
        level++;
        break;
      case 'narrative':
        sections.push(node.props.markdown);
        break;
      case 'callout':
        if (node.props.title) sections.push(`${heading} ${literal(node.props.title)}`);
        sections.push(node.props.body);
        break;
      case 'data_block': {
        const record = blocks.find(block => block.blockId === node.props.blockId)!;
        const attempt = currentReadyAttempt(record);
        if (attempt === null) break;
        const item = copies.get(attempt.snapshot.ref) as { component: string; props: BasePropsMap['table'] } | undefined;
        if (item?.component === 'table') {
          if (item.props.title) sections.push(`${heading} ${literal(item.props.title)}`);
          sections.push(tableMarkdown(item.props));
        }
        break;
      }
    }
    if ('children' in node) for (const child of node.children) walk(child, level);
  };
  const root = elements.get(spec.root)!;
  if (root.type !== 'report_root') throw new Error('Report has no root');
  walk(root.id, 2);
  return { title: root.props.title, markdown: sections.join('\n\n') };
}
