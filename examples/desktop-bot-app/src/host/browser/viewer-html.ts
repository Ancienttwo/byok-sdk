import { readFile } from 'node:fs/promises';

export const readViewerHtml = () => readFile(new URL('./viewer.html', import.meta.url), 'utf8');
