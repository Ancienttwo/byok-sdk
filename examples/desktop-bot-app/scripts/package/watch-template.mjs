// The watch Worker template (ADR-059 D5): src/watch/template.ts bundled for workerd as one ES module. The Host bundle
// embeds these bytes (bundle-host.mjs `define`), so the Host and its custody role deploy exactly what this build made and
// the SHA-256 of these bytes is the Host's `templateDigest`.
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../../', import.meta.url));

/** The Workers compatibility date the template is written against. */
export const WATCH_TEMPLATE_COMPATIBILITY_DATE = '2026-11-25';

/** The global the Host bundle defines with the template's bytes, base64. */
export const WATCH_TEMPLATE_GLOBAL = 'BYOK_WATCH_TEMPLATE';

/** Bundles the template; returns its bytes and esbuild metafile (inputs relative to the app root). */
export async function buildWatchTemplate() {
  const result = await build({
    absWorkingDir: root, entryPoints: ['src/watch/template.ts'], bundle: true, write: false, metafile: true,
    format: 'esm', platform: 'neutral', target: 'es2022', mainFields: ['module', 'main'], conditions: ['import'],
    legalComments: 'none', logLevel: 'silent',
  });
  if (result.warnings.length) throw new Error(`watch template build warnings: ${result.warnings.map(w => w.text).join('; ')}`);
  return { bytes: result.outputFiles[0].contents, metafile: result.metafile };
}

/** The `define` entries that embed the template in a Host bundle. */
export async function watchTemplateDefine() {
  const { bytes, metafile } = await buildWatchTemplate();
  return {
    define: {
      [WATCH_TEMPLATE_GLOBAL]: JSON.stringify(Buffer.from(bytes).toString('base64')),
      BYOK_WATCH_TEMPLATE_COMPATIBILITY_DATE: JSON.stringify(WATCH_TEMPLATE_COMPATIBILITY_DATE),
    },
    metafile,
  };
}
