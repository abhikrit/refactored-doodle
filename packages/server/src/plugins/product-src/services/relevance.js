// PRD-SRC-014 relevance, synonyms and languages - the parts the in-house provider of PRD-SRC-001
// needs now. The admin side (versions, history, the screens) is built with PRD-SRC-014 itself.
//
// BR-SRC-040: a boosting rule has a dimension (category, featured, location), a weight, an on/off
// state and a version; a synonym group belongs to a language. Boosting changes the order only,
// never which products are eligible.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';

const lower = (value) => String(value ?? '').trim().toLowerCase();
const synonymRepo = () => repository('SynonymGroup');
const boostRepo = () => repository('BoostingRule');

/** The words one term becomes: itself, its synonyms, its stem and the near-misses allowed. */
export async function expandAsync({ term, languageId = null, storeId = 1 }) {
  const words = [{ term: lower(term), weight: 1 }];
  const groups = await synonymRepo().getAllAsync((g) => g.isActive !== false
    && (languageId === null || g.languageId === null || Number(g.languageId) === Number(languageId)));
  for (const group of groups) {
    const members = (group.terms ?? []).map(lower);
    if (!members.includes(lower(term))) continue;
    for (const member of members) {
      if (member === lower(term)) continue;
      words.push({ term: member, weight: 0.9, via: `synonym of ${group.terms.join(', ')}` });
    }
  }
  // the stem: a plural written with s or es also finds the singular, and the other way round
  const stem = stemOf(lower(term));
  if (stem !== lower(term)) words.push({ term: stem, weight: 0.8, via: 'word form' });
  return words;
}

/** A small, written-down stemmer: enough for the plurals AC-SRC-014-01-04 describes. */
export function stemOf(term) {
  const word = lower(term);
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && word.endsWith('es')) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

/** The distance between two words, counted as single-character edits. */
export function editDistance(a, b) {
  const left = lower(a);
  const right = lower(b);
  const rows = left.length + 1;
  const columns = right.length + 1;
  const table = Array.from({ length: rows }, (_, i) => [i, ...Array(columns - 1).fill(0)]);
  for (let j = 0; j < columns; j += 1) table[0][j] = j;
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < columns; j += 1) {
      table[i][j] = Math.min(
        table[i - 1][j] + 1,
        table[i][j - 1] + 1,
        table[i - 1][j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1),
      );
    }
  }
  return table[rows - 1][columns - 1];
}

/** How many characters a word may be out by, as the client sets it (no default is stated). */
export async function typingDistanceAsync({ storeId = 1 }) {
  const distance = await getSettingAsync('srcsettings.typingdistance', storeId);
  return {
    distance: distance === undefined || distance === null ? null : Number(distance),
    stated: distance !== undefined && distance !== null,
    note: distance === undefined || distance === null
      ? 'how many characters a word may be out by is a client value with no default (srcsettings.typingdistance); only exact and synonym matches are made until one is set'
      : null,
  };
}

/** BR-SRC-040: the weight the boosting rules add to one product's score. */
export async function boostAsync({
  product, score, storeId = 1, district = null,
}) {
  const rules = await boostRepo().getAllAsync((r) => r.isActive === true
    && Number(r.storeId ?? storeId) === Number(storeId));
  let boosted = Number(score);
  for (const rule of rules) {
    if (rule.dimension === 'category'
      && (product.categoryIds ?? []).map(Number).includes(Number(rule.categoryId))) {
      boosted += Number(rule.weight ?? 0);
    }
    if (rule.dimension === 'featured' && product.showOnHomepage === true) {
      boosted += Number(rule.weight ?? 0);
    }
    if (rule.dimension === 'location' && district !== null
      && lower(rule.district) === lower(district)) {
      boosted += Number(rule.weight ?? 0);
    }
  }
  return boosted;
}

export const synonymGroupsAsync = ({ languageId = null } = {}) => synonymRepo()
  .getAllAsync((g) => languageId === null || Number(g.languageId) === Number(languageId));
export const boostingRulesAsync = ({ storeId = 1 } = {}) => boostRepo()
  .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId));
