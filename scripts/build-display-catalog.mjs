#!/usr/bin/env node
/** Static source-code UI catalog only. Never reads a database or runtime factory data.
 * Offline: node scripts/build-display-catalog.mjs --check
 * Sandbox pilot: node scripts/build-display-catalog.mjs --pilot
 * Sandbox generate/resume: node scripts/build-display-catalog.mjs --translate
 * Cache and review reports default to /tmp/sultan-display-catalog; not application data.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import crypto from 'node:crypto';
import ts from 'typescript';

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CATALOG_PATH = path.join(PROJECT_ROOT, 'lib/i18n/display-catalog.json');
export const MODEL = 'gpt-6-luna';
const ARABIC = /[\u0600-\u06ff]/;
export const ARABIC_LETTERS = /(?=\p{Script=Arabic})\p{Letter}/u;
const CACHE_VERSION = 'static-ui-en-v3';
const GLOSSARY = 'النخب الأول = First grade; النخب الثاني = Second grade; الدرزن/درزن = dozen; الزوج/زوج = pair; الروسو/روسو = Rosso linking; القلب/قلب (manufacturing stage) = Turning, NOT heart or Qalb; الكاوية/كاوية = Ironing; التحصيل = Collections; العهد/العهدة = custody records/custody or handover according to context; الأهداف الشهرية = Monthly goals. المصنع = factory, أمر إنتاج = production order, عهدة المواد = materials custody, تالف = damaged, هدر = waste, مقاسات مختلفة = various sizes, بدون رقم = no number. Proper names must be transliterated into Latin letters, not translated as prose.';

function filesIn(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en')).flatMap(entry => {
    const target = path.join(dir, entry.name);
    if (entry.isDirectory()) return /(?:^|\/)(?:node_modules|i18n|\.git|dist)(?:\/|$)/.test(target) ? [] : filesIn(target);
    return /\.(?:ts|tsx|js|jsx|mjs)$/.test(entry.name) ? [target] : [];
  });
}
function parse(file) {
  return ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, /x$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}
function literal(node) {
  return ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || ts.isJsxText(node);
}
function textOf(node) { return typeof node.text === 'string' ? node.text : ''; }
function serverFacing(node, sf) {
  const chain = [];
  for (let parent = node.parent, depth = 0; parent && depth < 8; parent = parent.parent, depth++) chain.push(parent);
  if (chain.some(parent => ts.isCallExpression(parent) && /(?:console\.|logger\.|log\(|warn\(|debug\(|\.query\(|\.execute\(|sql\b)/.test(parent.expression.getText(sf)))) return false;
  if (chain.some(parent => ts.isTaggedTemplateExpression(parent) && /sql/i.test(parent.tag.getText(sf)))) return false;
  return chain.some(parent =>
    (ts.isPropertyAssignment(parent) && ['message', 'error', 'description'].includes(parent.name.getText(sf).replace(/["']/g, ''))) ||
    ((ts.isNewExpression(parent) || ts.isCallExpression(parent)) && /(?:Error$|error$|\.addIssue$|\.min$|\.max$|\.refine$|\.regex$|\.nonempty$|\.positive$|\.int$|\.email$)/.test(parent.expression.getText(sf))) ||
    (ts.isThrowStatement(parent))
  );
}
export function extractStaticTexts(root = PROJECT_ROOT) {
  const texts = new Set();
  const locations = new Map();
  const counts = {};
  for (const dir of ['app', 'components', 'shared', 'lib', 'server']) {
    let occurrences = 0;
    for (const file of filesIn(path.join(root, dir))) {
      const sf = parse(file);
      const visit = node => {
        if (literal(node)) {
          const source = textOf(node).trim();
          if (source && ARABIC.test(source) && (dir !== 'server' || serverFacing(node, sf))) {
            texts.add(source); occurrences++;
            if (!locations.has(source)) locations.set(source, []);
            const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
            locations.get(source).push(`${path.relative(root, file)}:${line}`);
            // DOM and JSX collapse whitespace; include this exact displayed variant too.
            if (ts.isJsxText(node)) texts.add(source.replace(/\s+/g, ' '));
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    counts[dir] = occurrences;
  }
  // A print template is not itself a DOM text node. Include its visible snippets
  // independently so consumers never need to load an entire CSS/HTML key.
  for (const source of [...texts]) {
    if (source.includes('<')) {
      const visible = source.replace(/<(?:style|script)\b[^>]*>[\s\S]*?<\/(?:style|script)>/gi, '');
      for (const fragment of visible.split(/<[^>]*>/)) {
        const text = normalizeCatalogSource(fragment);
        if (text && ARABIC.test(text) && !text.startsWith('"')) texts.add(text);
      }
    } else if (ARABIC.test(source)) texts.add(normalizeCatalogSource(source));
  }
  return { texts: [...texts].sort(), locations, counts };
}
function objectPairs(file, objectName) {
  const result = {};
  const sf = parse(file);
  const visit = node => {
    if (ts.isVariableDeclaration(node) && node.name.getText(sf) === objectName && node.initializer && ts.isObjectLiteralExpression(node.initializer)) {
      for (const property of node.initializer.properties) if (ts.isPropertyAssignment(property) && ts.isStringLiteralLike(property.initializer)) {
        const key = ts.isStringLiteralLike(property.name) ? property.name.text : property.name.getText(sf);
        result[key] = property.initializer.text;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf); return result;
}
export function readOverrides(root = PROJECT_ROOT) {
  return objectPairs(path.join(root, 'lib/i18n/display-overrides.ts'), 'displayOverrides');
}
function seedTranslations(root) {
  const candidates = new Map();
  const add = (source, target) => {
    if (ARABIC.test(source) && !validateTranslation(source, target).length && !/(?:Qalb|\bHeart\b|\bRosso\b(?! linking))/i.test(target)) candidates.set(source, target);
  };
  const ar = objectPairs(path.join(root, 'lib/i18n/ar.ts'), 'ar');
  const en = objectPairs(path.join(root, 'lib/i18n/en.ts'), 'en');
  for (const [key, source] of Object.entries(ar)) if (en[key]) add(source, en[key]);
  for (const dir of ['app', 'components', 'shared', 'lib']) for (const file of filesIn(path.join(root, dir))) {
    const sf = parse(file);
    const visit = node => {
      if (ts.isCallExpression(node) && /(?:^|\.)localize$/.test(node.expression.getText(sf)) && node.arguments.length >= 3) {
        const [, a, b] = node.arguments;
        if (ts.isStringLiteralLike(a) && ts.isStringLiteralLike(b)) add(a.text.trim(), b.text.trim());
      }
      ts.forEachChild(node, visit);
    }; visit(sf);
  }
  return Object.fromEntries(candidates);
}
export function numericTokens(value) { return value.match(/[0-9\u0660-\u0669\u06f0-\u06f9]+(?:[.,:/-][0-9\u0660-\u0669\u06f0-\u06f9]+)*/g) ?? []; }
export function placeholderTokens(value) { return value.match(/\$\{[^}]*\}|\{\{[^}]*\}\}|\{[A-Za-z_][A-Za-z0-9_.]*\}|%(?:\d+\$)?[sdif]|⟦P\d+⟧/g) ?? []; }
export function codeTokens(value) {
  return value.match(/(?:https?:\/\/[^\s<>"']+|\b(?=[A-Za-z0-9_./-]*[A-Za-z])(?=[A-Za-z0-9_./-]*\d)[A-Za-z][A-Za-z0-9_./-]*\b)/g) ?? [];
}
export function normalizeCatalogSource(value) { return String(value).trim().replace(/\s+/g, ' '); }
export function enforceGlossary(source, target) {
  let result = target;
  if (/روسو/.test(source)) result = result.replace(/\bRosso(?:\s+linking)?\b/gi, 'Rosso linking');
  if (/القلب|مرحلة قلب/.test(source)) result = result.replace(/\b(?:Qalb|Heart)\b/gi, 'Turning');
  if (/كاوية/.test(source)) result = result.replace(/\b(?:Kawiya|Kawiyah)\b/gi, 'Ironing');
  if (/النخب الأول|نخب أول/.test(source)) result = result.replace(/\b(?:First[- ]quality|First[- ]class)\b/gi, 'First grade');
  if (/النخب الثاني|نخب ثاني/.test(source)) result = result.replace(/\b(?:Second[- ]quality|Second[- ]class)\b/gi, 'Second grade');
  return result;
}
export function validateTranslation(source, target) {
  const issues = [];
  if (typeof target !== 'string' || !target.trim()) return ['empty or non-string translation'];
  if (ARABIC_LETTERS.test(target)) issues.push('Arabic letters remain');
  for (const [name, fn] of [['numbers', numericTokens], ['placeholders', placeholderTokens], ['codes', codeTokens]]) {
    if (JSON.stringify(fn(source)) !== JSON.stringify(fn(target))) issues.push(`${name} missing, added or reordered`);
  }
  const tags = value => value.match(/<\/?[A-Za-z][^>]*>/g) ?? [];
  if (JSON.stringify(tags(source)) !== JSON.stringify(tags(target))) issues.push('HTML tags changed');
  const protectedBlocks = value => value.match(/<(?:style|script)\b[^>]*>[\s\S]*?<\/(?:style|script)>/gi) ?? [];
  if (JSON.stringify(protectedBlocks(source)) !== JSON.stringify(protectedBlocks(target))) issues.push('style/script content changed');
  if (/[⟦⟧]/.test(target) && !/[⟦⟧]/.test(source)) issues.push('unrestored protection marker');
  return issues;
}
export function protectText(source) {
  const tokens = [];
  const pattern = /<(?:style|script)\b[^>]*>[\s\S]*?<\/(?:style|script)>|<\/?[A-Za-z][^>]*>|\$\{[^}]*\}|\{\{[^}]*\}\}|\{[A-Za-z_][A-Za-z0-9_.]*\}|%(?:\d+\$)?[sdif]|https?:\/\/[^\s<>"']+|\b(?=[A-Za-z0-9_./-]*[A-Za-z])(?=[A-Za-z0-9_./-]*\d)[A-Za-z][A-Za-z0-9_./-]*\b|[0-9\u0660-\u0669\u06f0-\u06f9]+(?:[.,:/-][0-9\u0660-\u0669\u06f0-\u06f9]+)*/gi;
  const masked = source.replace(pattern, text => { const marker = `⟦P${String(tokens.length).padStart(4, '0')}⟧`; tokens.push(text); return marker; });
  return { masked, tokens };
}
export function restoreText(target, tokens) {
  const expected = tokens.map((_, i) => `⟦P${String(i).padStart(4, '0')}⟧`);
  const actual = target.match(/⟦P\d+⟧/g) ?? [];
  if (JSON.stringify(expected) !== JSON.stringify(actual)) throw new Error('protection markers missing, added or reordered');
  return target.replace(/⟦P(\d+)⟧/g, (_, index) => tokens[Number(index)]);
}
export function validateBatchItems(items, count) {
  return Array.isArray(items) && items.length === count && items.every((item, id) => item?.id === id && typeof item?.english === 'string');
}
export function parseBatchResponse(content) {
  // Some compatible providers return a valid JSON object followed by a note.
  // Extract only its balanced object, never reorder or synthesize its items.
  try { return JSON.parse(content); } catch {
    const start = content.indexOf('{'); let depth = 0, inString = false, escaped = false;
    for (let i = start; i >= 0 && i < content.length; i++) {
      const c = content[i];
      if (inString) { if (escaped) escaped = false; else if (c === '\\') escaped = true; else if (c === '"') inString = false; }
      else if (c === '"') inString = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) return JSON.parse(content.slice(start, i + 1));
    }
    throw new Error('No valid complete batch JSON');
  }
}
function batches(items) {
  const result = []; let batch = [], size = 0;
  for (const item of items) {
    const estimated = Math.max(40, protectText(item).masked.length * 1.5 + 70);
    if (batch.length && (batch.length >= 20 || size + estimated > 8000)) { result.push(batch); batch = []; size = 0; }
    batch.push(item); size += estimated;
  }
  if (batch.length) result.push(batch); return result;
}
const SYSTEM = `Translate static Arabic UI text of a Saudi socks factory application into meaningful natural English. Output only the requested JSON. ${GLOSSARY} Do not transliterate sentences or generic labels. Preserve all instructions, negations and business safeguards, including not inventing missing values. Input may be a sentence fragment or a partial HTML template: translate only visible Arabic words, keep all non-Arabic text, punctuation boundaries and every protection marker exactly once and in the SAME ORDER. Markers represent numbers, placeholders, codes and HTML: NEVER add numbers, dates, codes or new placeholders, and never expand a fragment with imagined content. Do not add greetings, explanations or complete missing parts. Do not leave any Arabic letters. Keep short labels short.`;
function cacheKey(source) { return crypto.createHash('sha256').update(`${CACHE_VERSION}\0${MODEL}\0${source}`).digest('hex'); }
function saveJSON(file, data) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n'); }
function summary(texts, catalog) {
  const missing = texts.filter(source => !Object.hasOwn(catalog, source));
  const invalid = Object.entries(catalog).flatMap(([source, target]) => {
    const issues = validateTranslation(source, target); return issues.length ? [{ source, target, issues }] : [];
  });
  return { sourceCount: texts.length, translatedCount: texts.length - missing.length, catalogCount: Object.keys(catalog).length, missingCount: missing.length, invalidCount: invalid.length, missing, invalid };
}
async function main() {
  const args = new Set(process.argv.slice(2));
  const cacheDir = process.env.DISPLAY_CATALOG_CACHE_DIR || '/tmp/sultan-display-catalog';
  const cacheFile = path.join(cacheDir, 'cache.json');
  const reportFile = path.join(cacheDir, 'report.json');
  const { texts, counts } = extractStaticTexts();
  if (args.has('--extract')) { saveJSON(path.join(cacheDir, 'sources.json'), texts); console.log(JSON.stringify({ sourceCount: texts.length, counts, file: path.join(cacheDir, 'sources.json') })); return; }
  const catalog = fs.existsSync(CATALOG_PATH) ? JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8')) : {};
  if (args.has('--check')) {
    const report = { ...summary(texts, catalog), counts }; saveJSON(reportFile, report);
    console.log(JSON.stringify({ ...report, missing: report.missing.slice(0, 10), invalid: report.invalid.slice(0, 5), reportFile }, null, 2));
    if (report.missingCount || report.invalidCount) process.exitCode = 1; return;
  }
  if (!args.has('--pilot') && !args.has('--translate')) throw new Error('Specify --extract, --check, --pilot or --translate. Network calls require an explicit translation flag.');
  const overrides = readOverrides(); const seeds = seedTranslations(PROJECT_ROOT);
  const cache = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, 'utf8')) : {};
  for (const source of texts) {
    const candidate = overrides[source] ?? seeds[source] ?? cache[cacheKey(source)]?.english ?? catalog[source] ?? (!ARABIC_LETTERS.test(source) ? source : undefined);
    if (candidate && !validateTranslation(source, candidate).length) catalog[source] = enforceGlossary(source, candidate);
    else delete catalog[source];
  }
  for (const [source, target] of Object.entries(overrides)) {
    const issues = validateTranslation(source, target);
    if (issues.length) throw new Error(`Invalid manual override: ${source}: ${issues.join(', ')}`);
    catalog[source] = target;
  }
  // OpenAI-compatible raw HTTP is supported only in the Manus sandbox. Never print credentials.
  if (process.env.MANUS_CONFIG_HOME || !process.env.OPENAI_API_BASE || !process.env.OPENAI_API_KEY) throw new Error('Sandbox OpenAI-compatible service is required.');
  const request = async (endpoint, body, retry = 0) => {
    let response;
    try {
      response = await fetch(`${process.env.OPENAI_API_BASE.replace(/\/$/, '')}/${endpoint}`, {
        method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(180000), redirect: 'error',
      });
    } catch { if (retry < 1) return request(endpoint, body, retry + 1); throw new Error('Sandbox LLM transport failed'); }
    let data; try { data = await response.json(); } catch { throw new Error(`Invalid LLM JSON (HTTP ${response.status})`); }
    if (!response.ok || data.error) {
      const detail = String(typeof data.error === 'string' ? data.error : data.error?.message ?? `HTTP ${response.status}`).split(process.env.OPENAI_API_KEY).join('[redacted]').slice(0, 500);
      const transient = [408, 409, 429].includes(response.status) || response.status >= 500 || /^(Rate limit exceeded|LLM concurrent request limit exceeded|Internal server error|Failed to (?:check credits|create proxy request|connect to LLM service|read response))$/.test(detail);
      if (transient && retry < 1) { await new Promise(resolve => setTimeout(resolve, 3500)); return request(endpoint, body, retry + 1); }
      const error = new Error(`LLM service: ${detail}`); error.fatal = /Insufficient credits|Unsupported model|expired|blocked|Authorization|Session not found/i.test(detail); throw error;
    }
    return data;
  };
  const llm = { models: async () => (await request('models')).data ?? [], chat: body => request('chat/completions', body) };
  const messageText = response => response.choices?.[0]?.message?.content;
  const mapLimit = async (items, limit, worker) => { let next = 0; await Promise.all(Array.from({ length: Math.min(items.length, limit) }, async () => { while (next < items.length) await worker(items[next++]); })); };
  const live = await llm.models(); const model = live.find(item => item.id === MODEL);
  if (!model || !model.capabilities?.supports_response_format_json_schema || !/Effort: none/.test(model.description)) throw new Error('The requested live model is unavailable or its contract changed. Stop; do not substitute a model.');
  saveJSON(path.join(cacheDir, 'model.json'), model);
  const allPending = texts.filter(source => !catalog[source]);
  const pilotPreferences = [
    'تتحدث لوحة المعلومات في الوقت الفعلي. يتم تحديث البيانات تلقائياً كل 30 ثانية. يمكنك الضغط على زر التحديث للحصول على أحدث البيانات فوراً.',
    'الحد الأدنى الافتراضي لكل صنف هو 50 درزناً. عند انخفاض الرصيد يظهر تنبيه لمسؤول المستودعات والأدمن، ولا يسمح النظام بإخراج كمية أكبر من الرصيد الفعلي.',
    'الشروط والأحكام', 'إصدار نموذج التنفيذ غير صالح', 'طلب خيوط الإنتاج والمواد الخام',
    'أحمد', 'جرام', 'الرصيد المتبقي', 'التوقيع مطلوب',
  ];
  const pending = args.has('--pilot') ? [...new Set([...pilotPreferences.filter(s => allPending.includes(s)), ...allPending.filter(s => !s.includes('<') && s.length > 70).slice(0, 6), ...allPending.filter(s => s.includes('<')).slice(0, 3), ...allPending])].slice(0, 25) : allPending;
  const work = batches(pending); let completed = 0, fatal = false; const failures = []; const usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }; const pilot = [];
  console.log(JSON.stringify({ mode: args.has('--pilot') ? 'pilot' : 'translate', sourceCount: texts.length, seedOrCachedCount: texts.length - allPending.length, pending: pending.length, batches: work.length, model: MODEL, reasoning: 'none', workers: 4, maxRetries: 1 }));
  const translateBatch = async batch => {
    if (fatal) return;
    const protectedItems = batch.map(source => protectText(source));
    const requestItems = protectedItems.map((item, id) => ({ id, source: item.masked }));
    try {
      const response = await llm.chat({ model: MODEL, reasoning: { effort: 'none' }, max_completion_tokens: 4096,
        messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: JSON.stringify({ items: requestItems }) }],
        response_format: { type: 'json_schema', json_schema: { name: 'static_ui_translation', strict: true, schema: { type: 'object', properties: { items: { type: 'array', items: { type: 'object', properties: { id: { type: 'integer' }, english: { type: 'string' } }, required: ['id', 'english'], additionalProperties: false } } }, required: ['items'], additionalProperties: false } } },
      });
      for (const key of Object.keys(usage)) usage[key] += response.usage?.[key] ?? 0;
      const result = parseBatchResponse(messageText(response));
      if (response.choices?.[0]?.finish_reason === 'length' || !validateBatchItems(result.items, batch.length)) throw new Error('response count/IDs invalid or truncated');
      for (let id = 0; id < batch.length; id++) {
        const source = batch[id]; let english;
        try {
          english = enforceGlossary(source, restoreText(result.items[id].english, protectedItems[id].tokens));
          const issues = validateTranslation(source, english);
          if (issues.length) throw new Error(issues.join('; '));
          catalog[source] = english; cache[cacheKey(source)] = { english, model: MODEL, reasoning: 'none', version: CACHE_VERSION }; completed++;
          if (args.has('--pilot')) pilot.push({ source, english });
        } catch (error) { failures.push({ source, output: english ?? result.items[id].english, error: error.message }); }
      }
      saveJSON(cacheFile, cache);
      console.log(`Validated ${completed}/${pending.length}; rejected ${failures.length}; tokens ${usage.total_tokens}`);
    } catch (error) {
      if (error.fatal) fatal = true;
      failures.push(...batch.map(source => ({ source, error: error.message, fatal: Boolean(error.fatal) })));
      console.log(`Batch stopped: ${error.message}`);
    }
  };
  await mapLimit(work, 4, async batch => { await translateBatch(batch); await new Promise(resolve => setTimeout(resolve, 500)); });
  // Overrides may be reviewed while a finite batch runs; always apply them last.
  Object.assign(catalog, readOverrides());
  for (const source of Object.keys(catalog)) catalog[source] = enforceGlossary(source, catalog[source]);
  if (args.has('--pilot')) saveJSON(path.join(cacheDir, 'pilot.json'), pilot);
  else saveJSON(CATALOG_PATH, Object.fromEntries(Object.keys(catalog).sort().map(source => [source, catalog[source]])));
  const report = { ...summary(texts, catalog), counts, model: MODEL, reasoning: 'none', workers: 4, maxRetries: 1, runTranslatedCount: completed, runFailures: failures, usage, estimatedCostUSD: usage.prompt_tokens * model.pricing.input_per_1m_usd / 1000000 + usage.completion_tokens * model.pricing.output_per_1m_usd / 1000000 };
  saveJSON(args.has('--pilot') ? path.join(cacheDir, 'pilot-report.json') : reportFile, report);
  console.log(JSON.stringify({ ...report, missing: report.missing.slice(0, 5), invalid: report.invalid.slice(0, 5), runFailures: failures.slice(0, 5) }, null, 2));
  if (failures.length || fatal) process.exitCode = 1;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => { console.error(error.message); process.exitCode = 1; });
