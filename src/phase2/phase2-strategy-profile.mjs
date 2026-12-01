import { TEACHING_RULES } from './phase2-strategy-rules.mjs';

export const RISK_LEVELS = Object.freeze(['low', 'medium', 'high']);
const defaultWeights = Object.freeze({ ukeire: 1, tatsu: 0.25, shanten: 0.75, risk: 3, nextSeat: 1 });
const defaultAutoDefense = Object.freeze({ enabled: true, consecutiveHighTurns: 3, threshold: 'high' });
const defaults = Object.freeze({
  weights: defaultWeights,
  autoDefense: defaultAutoDefense,
  rules: Object.freeze(['shape-tatsu', 'reading-discard']),
});

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function checkKeys(value, allowed, path) {
  if (!isRecord(value)) throw new Error(`${path} 必須是 JSON 物件。`);
  const unknown = Object.keys(value).find(key => !allowed.includes(key));
  if (unknown !== undefined) throw new Error(`${path}.${unknown} 是未知配置。`);
}

// Browser-safe version identifier. The source itself remains the record of intent.
function fingerprint(markdown) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(markdown)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  }
  return `fnv1a64-${hash.toString(16).padStart(16, '0')}`;
}

function compileStyle(style, path) {
  checkKeys(style, ['weights', 'autoDefense', 'rules', 'offenseOrder'], path);
  const weightInput = Object.hasOwn(style, 'weights') ? style.weights : {};
  const defenseInput = Object.hasOwn(style, 'autoDefense') ? style.autoDefense : {};
  const offenseOrder = Object.hasOwn(style, 'offenseOrder') ? style.offenseOrder : 'weighted';
  if (offenseOrder !== 'weighted' && offenseOrder !== 'shanten-first') {
    throw new Error(`${path}.offenseOrder 須為 weighted 或 shanten-first。`);
  }
  checkKeys(weightInput, Object.keys(defaultWeights), `${path}.weights`);
  checkKeys(defenseInput, Object.keys(defaultAutoDefense), `${path}.autoDefense`);
  const weights = { ...defaultWeights, ...weightInput };
  const autoDefense = { ...defaultAutoDefense, ...defenseInput };
  for (const [key, weight] of Object.entries(weights)) {
    if (!Number.isFinite(weight) || weight < 0 || weight > 100) {
      throw new Error(`${path}.weights.${key} 須為 0 至 100 的數字。`);
    }
  }
  if (typeof autoDefense.enabled !== 'boolean') throw new Error(`${path}.autoDefense.enabled 須為布林值。`);
  if (!Number.isSafeInteger(autoDefense.consecutiveHighTurns) || autoDefense.consecutiveHighTurns < 1 ||
      autoDefense.consecutiveHighTurns > 20) {
    throw new Error(`${path}.autoDefense.consecutiveHighTurns 須為 1 至 20 的整數。`);
  }
  if (!RISK_LEVELS.includes(autoDefense.threshold)) {
    throw new Error(`${path}.autoDefense.threshold 須為 low、medium 或 high。`);
  }
  const rules = Object.hasOwn(style, 'rules') ? style.rules : defaults.rules;
  if (!Array.isArray(rules) || rules.some(id => typeof id !== 'string' || !Object.hasOwn(TEACHING_RULES, id))) {
    throw new Error(`${path}.rules 含不明的教材規則編號。`);
  }
  if (new Set(rules).size !== rules.length) throw new Error(`${path}.rules 有重複的教材規則編號。`);
  const reference = rules.find(id => TEACHING_RULES[id].implementation === 'reference-only');
  if (reference) throw new Error(`${path}.rules 的 ${reference} 只供查考，影片可見資料尚不足以執行。`);
  if (weights.ukeire === 0 && weights.shanten === 0 && (weights.tatsu === 0 || !rules.includes('shape-tatsu'))) {
    throw new Error(`${path}.weights 至少要保留一項可執行的進攻依據。`);
  }
  return Object.freeze({ weights: Object.freeze(weights), autoDefense: Object.freeze(autoDefense), rules: Object.freeze([...rules]), offenseOrder });
}

export function compileStrategyProfile(markdown) {
  if (typeof markdown !== 'string' || markdown.length > 100_000) throw new Error('打法 Markdown 須為最多 100000 字元的文字。');
  const source = markdown.replace(/\r\n/gu, '\n');
  const blocks = [...source.matchAll(/^```(?:mahjong-strategy|json)[ \t]*\n([\s\S]*?)\n```[ \t]*$/gmu)];
  if (blocks.length !== 1) throw new Error('打法 Markdown 須有一個 mahjong-strategy 配置區塊。');
  let raw;
  try {
    raw = JSON.parse(blocks[0][1]);
  } catch (error) {
    throw new Error(`打法配置 JSON 無法讀取。${error.message}`, { cause: error });
  }
  checkKeys(raw, ['name', 'defaultStyle', 'styles'], 'profile');
  if (typeof raw.name !== 'string' || raw.name.trim() === '') throw new Error('profile.name 須填入名稱。');
  if (!isRecord(raw.styles) || Object.keys(raw.styles).length === 0) throw new Error('profile.styles 須包含具名打法。');
  const styles = Object.fromEntries(Object.entries(raw.styles).map(([name, style]) => {
    if (name.trim() === '') throw new Error('profile.styles 的打法名稱不能留白。');
    return [name, compileStyle(style, `profile.styles.${name}`)];
  }));
  if (typeof raw.defaultStyle !== 'string' || !Object.hasOwn(styles, raw.defaultStyle)) {
    throw new Error('profile.defaultStyle 須引用其中一個具名打法。');
  }
  return Object.freeze({
    schemaVersion: 1, name: raw.name.trim(), version: fingerprint(source), defaultStyle: raw.defaultStyle,
    styles: Object.freeze(styles),
  });
}

export const DEFAULT_STRATEGY_PROFILE = compileStrategyProfile([
  '# 預設台麻打法', '', '```mahjong-strategy',
  '{"name":"預設台麻打法","defaultStyle":"均衡","styles":{"均衡":{"offenseOrder":"shanten-first"}}}', '```', '',
].join('\n'));

const preferenceKey = profile => `open-mahjong.phase2.style.${profile.version}`;

export function loadStrategySelection(storage, profile) {
  const saved = storage.getItem(preferenceKey(profile));
  return Object.hasOwn(profile.styles, saved) ? saved : profile.defaultStyle;
}

export function saveStrategySelection(storage, profile, name) {
  if (!Object.hasOwn(profile.styles, name)) throw new Error(`未知打法「${name}」。`);
  storage.setItem(preferenceKey(profile), name);
}
