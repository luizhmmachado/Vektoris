import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ALL_PRESETS, DEFAULT_FALLBACK_CHAIN, FREE_CLOUD_PRESETS } from '../dist/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const output = resolve(here, '../../../apps/desktop/src-tauri/resources/providers.json');

const payload = {
  defaultChain: [...DEFAULT_FALLBACK_CHAIN],
  freeCloudIds: FREE_CLOUD_PRESETS.map((preset) => preset.id),
  providers: ALL_PRESETS,
};

await mkdir(dirname(output), { recursive: true });
await writeFile(output, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
console.log(`Wrote ${ALL_PRESETS.length} provider presets to ${output}`);
