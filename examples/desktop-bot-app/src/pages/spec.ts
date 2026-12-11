import { z } from 'zod';
import { PAGE_LIMITS } from './limits.ts';
import { refusePage, type PageFailure, type PageIssue, type PageOutcome } from './types.ts';

/** Lone UTF-16 surrogates cannot round-trip cleanly through UTF-8 files or SQLite TEXT. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const noLoneSurrogates = (label: string) => (value: string) => !LONE_SURROGATE.test(value);

export const pageIdSchema = z.int().min(1);

export const pageEditSchema = z.strictObject({
  find: z.string().min(1).refine(noLoneSurrogates('find'), 'find must be valid Unicode'),
  replace: z.string().refine(noLoneSurrogates('replace'), 'replace must be valid Unicode'),
});

export const createPageInputSchema = z.strictObject({
  title: z.string().min(1).max(PAGE_LIMITS.titleMaxChars)
    .refine(value => value.trim().length > 0, 'Title must not be blank')
    .refine(noLoneSurrogates('title'), 'title must be valid Unicode'),
  html: z.string().min(1).refine(noLoneSurrogates('html'), 'html must be valid Unicode'),
});

export const updatePageInputSchema = z.strictObject({
  pageId: pageIdSchema,
  baseVersion: z.int().min(1),
  edits: z.array(pageEditSchema).min(1).max(PAGE_LIMITS.editsMaxCount).optional(),
  html: z.string().min(1).refine(noLoneSurrogates('html'), 'html must be valid Unicode').optional(),
  note: z.string().min(1).max(PAGE_LIMITS.noteMaxChars)
    .refine(value => value.trim().length > 0, 'note must not be blank')
    .refine(noLoneSurrogates('note'), 'note must be valid Unicode')
    .optional(),
}).superRefine((value, ctx) => {
  const hasEdits = value.edits !== undefined;
  const hasHtml = value.html !== undefined;
  if (hasEdits === hasHtml) {
    ctx.addIssue({
      code: 'custom',
      path: [],
      message: 'Provide either edits or html, not both and not neither',
    });
  }
});

export const readPageInputSchema = z.strictObject({
  pageId: pageIdSchema.optional(),
});

export type PageEdit = z.infer<typeof pageEditSchema>;
export type CreatePageInput = z.infer<typeof createPageInputSchema>;
export type UpdatePageInput = z.infer<typeof updatePageInputSchema>;
export type ReadPageInput = z.infer<typeof readPageInputSchema>;

const UTF8_ENCODER = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return UTF8_ENCODER.encode(text).byteLength;
}

function pointerOf(path: readonly PropertyKey[]): string {
  return path.map(segment => `/${String(segment).replace(/~/g, '~0').replace(/\//g, '~1')}`).join('');
}

function zodFailure(error: z.ZodError): { readonly ok: false; readonly failure: PageFailure } {
  const issues: PageIssue[] = error.issues.slice(0, 20).map(issue => ({
    pointer: pointerOf(issue.path),
    keyword: issue.code,
    message: issue.message,
  }));
  return {
    ok: false,
    failure: {
      error: 'PAGE_INVALID',
      reason: 'schema',
      issues,
    },
  };
}

export function checkPageHtmlBytes(html: string, pointer = '/html'): PageOutcome<number> {
  const bytes = utf8ByteLength(html);
  if (bytes > PAGE_LIMITS.htmlMaxBytes) {
    return refusePage(
      'PAGE_TOO_LARGE',
      'html-max-bytes',
      pointer,
      `Page HTML is ${bytes} UTF-8 bytes, exceeding the ${PAGE_LIMITS.htmlMaxBytes}-byte limit`,
    );
  }
  return { ok: true, value: bytes };
}

export function validateCreatePageInput(args: unknown): PageOutcome<CreatePageInput> {
  const parsed = createPageInputSchema.safeParse(args);
  if (!parsed.success) return zodFailure(parsed.error);
  const size = checkPageHtmlBytes(parsed.data.html, '/html');
  if (!size.ok) return size;
  return { ok: true, value: parsed.data };
}

export function validateUpdatePageInput(args: unknown): PageOutcome<UpdatePageInput> {
  const parsed = updatePageInputSchema.safeParse(args);
  if (!parsed.success) return zodFailure(parsed.error);
  if (parsed.data.html !== undefined) {
    const size = checkPageHtmlBytes(parsed.data.html, '/html');
    if (!size.ok) return size;
  }
  return { ok: true, value: parsed.data };
}

export function validateReadPageInput(args: unknown): PageOutcome<ReadPageInput> {
  const parsed = readPageInputSchema.safeParse(args);
  if (!parsed.success) return zodFailure(parsed.error);
  return { ok: true, value: parsed.data };
}

/**
 * Applies `edits` sequentially against `baseHtml`. Each `find` must occur exactly once (checked with
 * `indexOf(find, first + 1)` so overlapping repeats are refused too), and replacement is literal (`slice`).
 */
export function applyPageEdits(baseHtml: string, edits: readonly PageEdit[]): PageOutcome<string> {
  let current = baseHtml;
  for (let index = 0; index < edits.length; index += 1) {
    const { find, replace } = edits[index]!;
    const first = current.indexOf(find);
    if (first === -1) {
      return refusePage(
        'PAGE_EDIT_NOT_FOUND',
        'edit-not-found',
        `/edits/${index}/find`,
        'Edit target string was not found in the page HTML; call read_page to inspect the current version',
      );
    }
    if (current.indexOf(find, first + 1) !== -1) {
      return refusePage(
        'PAGE_EDIT_AMBIGUOUS',
        'edit-ambiguous',
        `/edits/${index}/find`,
        'Edit target string occurs more than once; provide more surrounding context so it matches exactly once',
      );
    }
    current = `${current.slice(0, first)}${replace}${current.slice(first + find.length)}`;
  }
  const size = checkPageHtmlBytes(current, '/edits');
  if (!size.ok) return size;
  return { ok: true, value: current };
}
