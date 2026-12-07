import { describe, expect, it } from 'vitest';
import { threadLifecycleVectors } from './thread-lifecycle-vectors.test-support';

threadLifecycleVectors({ describe, it, expect }, 'pure rules');
