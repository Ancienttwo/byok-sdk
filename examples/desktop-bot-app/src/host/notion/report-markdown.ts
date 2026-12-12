import type { ReportRecord } from '../store/types.ts';

const literal = (text: string) => text.replace(/[\r\n]+/g, ' ').replace(/[\\*`_~\[\]<>|]/g, '\\$&');

/** Export the stored report layout. Data blocks are finance widgets, whose pinned snapshots it does not render. */
export function reportMarkdown(report: ReportRecord): { title: string; markdown: string } {
  const { spec } = report;
  const elements = new Map(spec.elements.map(element => [element.id, element]));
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
    }
    if ('children' in node) for (const child of node.children) walk(child, level);
  };
  const root = elements.get(spec.root)!;
  if (root.type !== 'report_root') throw new Error('Report has no root');
  walk(root.id, 2);
  return { title: root.props.title, markdown: sections.join('\n\n') };
}
