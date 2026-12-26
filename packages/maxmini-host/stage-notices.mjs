import { copyFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
const dir = fileURLToPath(new URL('./dist/licenses/', import.meta.url));
const docs = fileURLToPath(new URL('./dist/docs/', import.meta.url));
mkdirSync(docs, { recursive: true });
copyFileSync(new URL('../../docs/AGENT_SETUP_PROMPT.md', import.meta.url), join(docs, 'AGENT_SETUP_PROMPT.md'));
mkdirSync(dir, { recursive: true });
copyFileSync(new URL('./src/vendor-upstream/magpie/LICENSE', import.meta.url), join(dir, 'MAGPIE-LICENSE'));
for (const name of ['LICENSE', 'NOTICE', 'PI-LICENSE', 'MINIMAX_CHANGES.md', 'UPSTREAM_MANIFEST.json']) {
  copyFileSync(new URL(`./src/vendor-upstream/minimax-code/${name}`, import.meta.url), join(dir, name));
}
copyFileSync(new URL('../../THIRD_PARTY_NOTICES.md', import.meta.url), join(dir, 'THIRD_PARTY_NOTICES.md'));
copyFileSync(new URL('../../LICENSE', import.meta.url), join(dir, 'SUNNY-LICENSE'));
