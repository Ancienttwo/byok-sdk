import { frames } from './frames.ts';
import { THREAD_STATUSES, type ThreadStatus } from './project.ts';

/** One thread's report to `main`, as the owner reads it: which thread, where it stands and what it said (ADR-057 D6). */
export interface ThreadReportPart {
  readonly threadId: string;
  readonly title: string;
  readonly status: ThreadStatus;
  readonly summary: string;
}

const LABEL = /^thread report \d+$/;

/**
 * The reports of a `thread_report` Turn's request: K8 writes each as one length-framed block (`threadReportRequest`),
 * joined by one newline. Undefined when the request is not in that form.
 */
export function threadReportParts(request: string): ThreadReportPart[] | undefined {
  const blocks = frames(request);
  if (blocks === undefined) return undefined;
  const parts: ThreadReportPart[] = [];
  for (const block of blocks) {
    const { threadId, title, status } = block.meta;
    if (!LABEL.test(block.label) || typeof threadId !== 'string' || typeof title !== 'string'
      || !(THREAD_STATUSES as readonly unknown[]).includes(status)) return undefined;
    parts.push({ threadId, title, status: status as ThreadStatus, summary: block.body });
  }
  return parts;
}
