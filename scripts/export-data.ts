/**
 * Export the tweak database and built-in profiles to JSON for the Rust
 * backend (src-tauri/data). The TypeScript files stay the source of truth;
 * run `npm run export:data` after editing them.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATEGORY_LABELS, TWEAKS } from '../src/tweaks';
import { BUILTIN_PROFILES } from '../src/profiles/builtin';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'src-tauri', 'data');
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'tweaks.json'), `${JSON.stringify(TWEAKS, null, 1)}\n`);
writeFileSync(join(out, 'profiles.json'), `${JSON.stringify(BUILTIN_PROFILES, null, 1)}\n`);
writeFileSync(join(out, 'categories.json'), `${JSON.stringify(CATEGORY_LABELS, null, 1)}\n`);
console.log(`exported ${TWEAKS.length} tweaks, ${BUILTIN_PROFILES.length} profiles → ${out}`);
