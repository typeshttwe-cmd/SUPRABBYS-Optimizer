import { TWEAKS, CATEGORY_LABELS } from '../tweaks';
import type { TweakDefinition } from '../engine/types';

export { TWEAKS, CATEGORY_LABELS };
export const TWEAK_MAP = new Map<string, TweakDefinition>(TWEAKS.map((t) => [t.id, t]));

/** Lowercased haystack per tweak for fast search. */
export const SEARCH_INDEX = new Map<string, string>(
  TWEAKS.map((t) => [t.id, `${t.name} ${t.description} ${t.technical} ${t.subcategory} ${t.id} ${t.tags.join(' ')} ${CATEGORY_LABELS[t.category]}`.toLowerCase()]),
);
