// Dev helper: print every tweak as "id | impact | risk | tags".
import { TWEAKS } from '../src/tweaks';
for (const t of TWEAKS) console.log(`${t.id} | ${t.impact} | ${t.risk} | ${t.tags.join(',')}`);
