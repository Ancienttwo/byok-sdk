/**
 * What the Host and its widget MCP child share (ADR-053 D5). Plain Node loads the child in the tests, so neither this
 * file nor `mcp-server.ts` imports Host composition code.
 */
import type { McpToolsetConfig } from '@byok-sdk/client';
import { reportLayoutSpec, reportPatchInput } from '@byok-sdk/protocol/report-layout';
import { z } from 'zod';
import { FULL_CATALOG } from '../../widgets/spec.ts';

/** The single task-assertion audience that the desktop Host mints and verifies for its widget toolset. */
export const WIDGET_TOOLSET_AUDIENCE = 'byok-desktop-widgets' as const;
/** The reserved toolset id, and the name of its one server. No user toolset may use either. */
export const WIDGET_TOOLSET_ID = 'byok-desktop-widgets';
export const RENDER_WIDGET_TOOL = 'render_widget';
/** ADR-056 D3: lays out a report over widgets that `render_widget` returned in this Turn. */
export const COMPOSE_REPORT_TOOL = 'compose_report';
export const PATCH_REPORT_TOOL = 'patch_report';
export const READ_REPORT_TOOL = 'read_report';
/** The argv command under which the Host executable re-enters as the widget MCP server. */
export const WIDGET_MCP_COMMAND = 'byok-desktop-widgets-mcp';
export const WIDGET_ROUTE = '/desktop/widgets/render';
export const REPORT_ROUTE = '/desktop/widgets/report';
export const REPORT_PATCH_ROUTE = '/desktop/widgets/report-patch';
export const REPORT_READ_ROUTE = '/desktop/widgets/report-read';

export const WIDGET_TOOL_ROUTES = {
  [RENDER_WIDGET_TOOL]: WIDGET_ROUTE,
  [COMPOSE_REPORT_TOOL]: REPORT_ROUTE,
  [PATCH_REPORT_TOOL]: REPORT_PATCH_ROUTE,
  [READ_REPORT_TOOL]: REPORT_READ_ROUTE,
} as const;
export type WidgetToolRoute = (typeof WIDGET_TOOL_ROUTES)[keyof typeof WIDGET_TOOL_ROUTES];

/** The one catalog that the child advertises and the route validates against. */
export const WIDGET_CATALOG = FULL_CATALOG;

/** The `inputSchema` of `compose_report`: L1's layout spec with desktop authoring guidance (ADR-056 D3). */
export const REPORT_INPUT_SCHEMA = {
  ...z.toJSONSchema(reportLayoutSpec, { io: 'input' }),
  description: 'In cited text, use only numbers a cited block shows. Show changes, ratios and growth rates in widgets. Do not compute them in prose.',
};
export const PATCH_REPORT_INPUT_SCHEMA = z.toJSONSchema(reportPatchInput, { io: 'input' });
export const READ_REPORT_INPUT = reportPatchInput.pick({ reportId: true }).partial();
export const READ_REPORT_INPUT_SCHEMA = z.toJSONSchema(READ_REPORT_INPUT, { io: 'input' });

/** How the daemon starts the widget MCP server, before the arguments that the Host and the daemon append. */
export interface WidgetServerCommand {
  readonly command: string;
  readonly args: readonly string[];
}

/** The reserved toolset definition. The daemon appends the context path after `serverUrl`, because of `taskContext`. */
export function widgetToolset({ command, args }: WidgetServerCommand, serverUrl: string): McpToolsetConfig {
  return {
    exposure: 'direct',
    mcpServers: {
      [WIDGET_TOOLSET_ID]: { command, args: [...args, serverUrl], taskContext: true, approveTools: Object.keys(WIDGET_TOOL_ROUTES) },
    },
  };
}

/**
 * The JSON text of a value that `JSON.parse` made. The Host is the only validator, so it must see what the model sent:
 * `JSON.stringify` writes the `Infinity` of `1e999` as `null`, loses `-0`, and overflows the stack on deep nesting.
 */
export function encodeJson(value: unknown): string {
  const parts: string[] = [];
  const steps: ({ readonly text: string } | { readonly value: unknown })[] = [{ value }];
  for (let step = steps.pop(); step !== undefined; step = steps.pop()) {
    if ('text' in step) {
      parts.push(step.text);
      continue;
    }
    const node = step.value;
    if (Array.isArray(node)) {
      parts.push('[');
      steps.push({ text: ']' });
      for (let index = node.length - 1; index >= 0; index--) steps.push({ value: node[index] }, { text: index === 0 ? '' : ',' });
    } else if (typeof node === 'object' && node !== null) {
      const members = Object.entries(node);
      parts.push('{');
      steps.push({ text: '}' });
      for (let index = members.length - 1; index >= 0; index--) {
        const [key, member] = members[index]!;
        steps.push({ value: member }, { text: `${index === 0 ? '' : ','}${JSON.stringify(key)}:` });
      }
    } else if (typeof node === 'number' && !Number.isFinite(node)) {
      parts.push(node > 0 ? '1e999' : '-1e999');
    } else {
      parts.push(Object.is(node, -0) ? '-0' : JSON.stringify(node));
    }
  }
  return parts.join('');
}
