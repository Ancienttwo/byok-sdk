import { frames } from './frames.ts';

/**
 * The parts of a forward Turn's request (ADR-057 D4b). K8 writes the quoted message and the optional note each as one
 * length-framed block (`forwardRequest`, read by {@link frames}).
 */
export interface ForwardParts {
  readonly text: string;
  readonly author: 'owner' | 'bot';
  readonly note?: string;
}

/** The quoted message and note of a forward request, or undefined when the request is not in K8's forward form. */
export function forwardParts(request: string): ForwardParts | undefined {
  const blocks = frames(request);
  if (blocks === undefined || blocks.length > 2) return undefined;
  const [message, note] = blocks as [typeof blocks[0], typeof blocks[1] | undefined];
  const author = message.meta.author;
  if (message.label !== 'forwarded message' || (author !== 'owner' && author !== 'bot')) return undefined;
  if (note === undefined) return { text: message.body, author };
  if (note.label !== 'forward note' || typeof note.meta.author !== 'string') return undefined;
  return { text: message.body, author, note: note.body };
}
