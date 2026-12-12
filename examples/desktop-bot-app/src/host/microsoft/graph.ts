import type { z } from 'zod';
import { oauthFailure } from '../oauth/native.ts';

export const GRAPH_ORIGIN = 'https://graph.microsoft.com';

export function graphUrl(path: string, origin: string): URL {
  return new URL(`/v1.0${path}`, origin);
}

export async function graphReply<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  if (!response.ok) throw await oauthFailure(response, 'Microsoft Graph');
  return schema.parse(await response.json());
}
