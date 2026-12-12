import { NOTION_ORIGINS } from '../../bridge/domains/notion.ts';
import { openHostExternalUrl } from '../external-url.ts';

export const openNotionUrl = (target: string): Promise<void> => openHostExternalUrl(target, NOTION_ORIGINS);
