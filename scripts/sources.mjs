/** Read release metadata and ratings from Wikidata and Steam, and story times from IGDB. */
import { setTimeout as delay } from 'node:timers/promises';
import { normalizeSearch } from '../assets/model.js';
import providers from './providers.json' with { type: 'json' };

const IGDB_SLUG = /^[a-z0-9][a-z0-9~$-]*$/;
const WIKI_ID = /^Q[1-9]\d*$/;
const STAGE = { Q3295609: 'beta', Q2122918: 'alpha', Q17042291: 'early access' };
const RELEASE = 'Q116856827';

export const positiveInt = (number) => Number.isSafeInteger(number) && number > 0;

function withQuery(endpoint, params) {
  const url = new URL(endpoint);
  url.search = new URLSearchParams(params);
  return url;
}

function slices(items, size) {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));
}

export async function requestJson(url, options = {}) {
  const origin = new URL(url);
  const context = `${origin.host}${origin.pathname}`;
  for (let attempt = 0; attempt < 4; attempt++) {
    let response;
    try {
      response = await fetch(url, { ...options, signal: AbortSignal.timeout(25000), redirect: 'error' });
    } catch (error) {
      if (attempt === 3) throw new Error(`${context} could not be reached (${error.cause?.code ?? error.name})`);
      await delay(800 * 2 ** attempt);
      continue;
    }
    if (response.ok) {
      try { return await response.json(); }
      catch { throw new Error(`${context} returned invalid JSON`); }
    }
    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable || attempt === 3) throw new Error(`${context} returned HTTP ${response.status}`);
    const wait = Number(response.headers.get('retry-after'));
    if (wait > 60) throw new Error(`${context} is rate-limited for ${wait} seconds. Retry later.`);
    await response.body?.cancel();
    await delay(wait > 0 ? wait * 1000 : 1500 * 2 ** attempt);
  }
}

function statements(entity, property) {
  return (entity.claims?.[property] ?? []).filter(({ rank, mainsnak }) => rank !== 'deprecated' && mainsnak?.snaktype === 'value');
}

const valueOf = (claim) => claim?.datavalue?.value;
const claimValue = (statement) => valueOf(statement.mainsnak);
const qualifierValues = (statement, property) => (statement.qualifiers?.[property] ?? []).map(valueOf);
const sourceTitle = (page) => page.replace(/ \((?:\d{4}(?: video game)?|video game)\)$/iu, '');
const storeName = (name) => normalizeSearch(name.replace(/[™®©]/gu, '').replace(/(?<=\p{L}):(?=\p{L})/gu, ': '));

function publication(entity) {
  const claims = statements(entity, 'P577').flatMap((statement) => {
    const value = claimValue(statement);
    const year = Number(/^\+(\d{4})-/.exec(value?.time)?.[1]);
    if (!Number.isInteger(year) || year < 1950 || year > new Date().getUTCFullYear() || value.precision < 9) return [];
    const roles = qualifierValues(statement, 'P3831').map((role) => role?.id);
    const stage = roles.map((role) => STAGE[role]).find(Boolean) ?? null;
    return [{ year, stage, isFull: roles.includes(RELEASE), preferred: statement.rank === 'preferred' }];
  });
  const released = claims.filter((claim) => !claim.stage);
  const candidates = released.length ? released : claims;
  if (!candidates.length) return { year: null, stage: null };
  const { year, stage } = [...candidates].sort((a, b) => Number(b.isFull) - Number(a.isFull) || Number(b.preferred) - Number(a.preferred) || a.year - b.year)[0];
  return { year, stage };
}

export function wikiRecord(game, entity) {
  if (!entity || entity.id !== game.wikidata?.id || entity.missing !== undefined) return null;
  const page = entity.sitelinks?.enwiki?.title;
  if (game.wikidata.page && page !== game.wikidata.page) return null;
  const sourceLabel = entity.labels?.en?.value ?? entity.labels?.mul?.value ?? page;
  if (!sourceLabel || game.wikidata.label && sourceLabel !== game.wikidata.label) return null;
  const rawTitle = sourceLabel;
  const developers = statements(entity, 'P178');
  const core = developers.filter(({ qualifiers }) => !qualifiers || !['P400', 'P2868', 'P580'].some((key) => key in qualifiers));
  const studioIds = [...new Set((core.length ? core : developers).map((entry) => claimValue(entry)?.id).filter((id) => typeof id === 'string' && WIKI_ID.test(id)))];
  const steamIds = [...new Set(statements(entity, 'P1733').map((entry) => Number(claimValue(entry))).filter(positiveInt))];
  const igdbSlugs = statements(entity, 'P5794').flatMap((entry) => {
    const slug = claimValue(entry);
    if (typeof slug !== 'string' || !IGDB_SLUG.test(slug)) return [];
    const id = Number(qualifierValues(entry, 'P9043')[0]);
    return [{ slug, id: positiveInt(id) ? id : null }];
  });
  const slugMatches = igdbSlugs.filter((entry) => normalizeSearch(entry.slug) === normalizeSearch(sourceTitle(rawTitle)));
  const igdb = slugMatches.length === 1 ? slugMatches[0] : igdbSlugs.length === 1 ? igdbSlugs[0] : null;
  return {
    qid: entity.id,
    title: sourceTitle(rawTitle),
    revision: positiveInt(entity.lastrevid) ? entity.lastrevid : null,
    ...publication(entity),
    studioIds,
    steamIds,
    igdb,
  };
}

async function getEntities(ids, props, read, userAgent) {
  const uniqueIds = [...new Set(ids)];
  const entities = new Map();
  for (const batch of slices(uniqueIds, 40)) {
    const request = withQuery(providers.wikidata, { action: 'wbgetentities', ids: batch.join('|'), props, languages: 'en|mul', sitefilter: 'enwiki', format: 'json', maxlag: '15' });
    for (let attempt = 0; ; attempt++) {
      const payload = await read(request, { headers: { 'User-Agent': userAgent } });
      if (payload?.success === 1 && payload.entities && typeof payload.entities === 'object') {
        for (const [id, entity] of Object.entries(payload.entities)) entities.set(id, entity);
        console.log(`[${entities.size}/${uniqueIds.length}] Wikidata · ${batch[0]}`);
        break;
      }
      if (payload?.error?.code !== 'maxlag') throw new Error('Wikidata did not return the requested entities');
      if (attempt === 2) throw new Error('Wikidata replicas are behind. Retry the refresh after the service recovers.');
      await delay(5000 * (attempt + 1));
    }
  }
  return entities;
}

export async function collectWiki(games, read = requestJson) {
  const repo = process.env.GITHUB_REPOSITORY;
  const userAgent = process.env.WIKIMEDIA_USER_AGENT ?? (repo ? `CanonVault/1.0 (https://github.com/${repo})` : 'CanonVault/1.0 (static game catalogue metadata build)');
  const ids = games.flatMap((game) => game.wikidata ? [game.wikidata.id] : []);
  const entities = await getEntities(ids, 'info|labels|claims|sitelinks', read, userAgent);
  const raw = new Map(games.flatMap((game) => {
    const row = game.wikidata && wikiRecord(game, entities.get(game.wikidata.id));
    if (game.wikidata && !row) console.warn(`Wikidata identity could not be confirmed for ${game.id}`);
    return row ? [[game.id, row]] : [];
  }));
  const studios = await getEntities([...raw.values()].flatMap((record) => record.studioIds), 'labels', read, userAgent);
  return Object.fromEntries([...raw].map(([id, { studioIds, ...record }]) => [id, {
    ...record,
    developers: [...new Set(studioIds.map((studioId) => studios.get(studioId)?.labels?.mul?.value ?? studios.get(studioId)?.labels?.en?.value).filter(Boolean))],
  }]));
}

export function steamSummary(response) {
  const score = response?.response?.query_summary;
  if (!score) return null;
  const { total_positive: positive, total_negative: negative, total_reviews: total } = score;
  if (![positive, negative, total].every((count) => Number.isSafeInteger(count) && count >= 0) || positive + negative !== total) return null;
  return { positive, total };
}

function criticScore(app) {
  const score = app.metacritic?.score;
  if (!Number.isInteger(score) || score < 0 || score > 100) return null;
  try {
    const url = new URL(app.metacritic.url);
    const isPC = /^\/game\/pc\/[a-z0-9-]+\/?$/i.test(url.pathname);
    if (!['https:', 'http:'].includes(url.protocol) || !['metacritic.com', 'www.metacritic.com'].includes(url.hostname) || !isPC) return null;
    return { score };
  } catch { return null; }
}

export async function collectSteamGame(game, metadata, read = requestJson) {
  if (game.group || game.noSteam) return null;
  const ids = game.steam ? [game.steam.id] : metadata?.steamIds ?? [];
  const names = game.steam ? [game.steam.name] : [game.title, metadata?.title];
  const expected = new Set(names.filter(Boolean).map((name) => storeName(game.steam ? name : sourceTitle(name))));
  const candidates = [];
  for (const id of ids) {
    const payload = await read(withQuery(providers.steamStore, { appids: String(id), cc: 'us', l: 'english' }));
    const app = payload?.[id]?.data;
    if (app?.type === 'game' && app.steam_appid === id && typeof app.name === 'string' && expected.has(storeName(game.steam ? app.name : sourceTitle(app.name)))) candidates.push(app);
  }
  if (candidates.length !== 1) return null;
  const [app] = candidates;
  const id = app.steam_appid;
  const reviews = await read(withQuery(providers.steamReviews, {
    input_json: JSON.stringify({ appid: id, filter: 1, num_per_page: 1, languages: ['all'], purchase_type: 0, review_type: 0 }),
  }));
  const summary = steamSummary(reviews);
  const releaseDate = app.release_date;
  const year = releaseDate?.coming_soon === false ? Number(/\b(\d{4})$/.exec(releaseDate.date)?.[1]) : NaN;
  const release = game.steam?.storeRelease ? {
    year: Number.isInteger(year) && year >= 1950 && year <= new Date().getUTCFullYear() ? year : null,
    developers: Array.isArray(app.developers) ? app.developers.filter((name) => typeof name === 'string' && name.trim()) : [],
  } : null;
  return { id, name: app.name, scope: game.steam?.scope ?? false, critic: criticScore(app), release, ...(summary ?? { positive: null, total: null }) };
}

export async function collectSteam(games, metadata, read = requestJson) {
  const candidates = games.filter((game) => !game.group && !game.noSteam && (game.steam || metadata[game.id]?.steamIds?.length));
  const ratings = {};
  let cursor = 0;
  let completed = 0;
  let failed;
  async function worker() {
    while (cursor < candidates.length && !failed) {
      const game = candidates[cursor++];
      try {
        const rating = await collectSteamGame(game, metadata[game.id], read);
        if (rating) ratings[game.id] = rating;
        completed++;
        if (completed % 10 === 0 || completed === candidates.length) console.log(`[${completed}/${candidates.length}] Steam · ${game.id}`);
      } catch (error) {
        failed ??= new Error(`Steam verification failed for ${game.id}. ${error.message}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, candidates.length) }, worker));
  if (failed) throw failed;
  return ratings;
}

function groupByKey(items, key) {
  const groups = new Map();
  for (const item of items) {
    const list = groups.get(key(item));
    if (list) list.push(item);
    else groups.set(key(item), [item]);
  }
  return groups;
}

export function matchIgdb(games, metadata, records, times) {
  const bySlug = groupByKey(records, (record) => record.slug);
  const byId = groupByKey(times, (time) => time.game_id);
  return Object.fromEntries(games.flatMap((game) => {
    const target = metadata[game.id]?.igdb;
    if (!target || game.group || game.noTime) return [];
    const matches = bySlug.get(target.slug);
    if (matches?.length !== 1) return [];
    const [record] = matches;
    if (!positiveInt(record.id) || target.id && target.id !== record.id) return [];
    const durations = byId.get(record.id);
    if (durations?.length !== 1) return [];
    const [entry] = durations;
    if (!positiveInt(entry.hastily) || !positiveInt(entry.count)) return [];
    return [[game.id, { gameId: record.id, slug: record.slug, seconds: entry.hastily, count: entry.count }]];
  }));
}

export async function collectIgdb(games, metadata, credentials, read = requestJson) {
  const selected = games.filter((game) => !game.group && !game.noTime && metadata[game.id]?.igdb);
  if (selected.length === 0) return {};
  const token = await read(providers.twitchToken, {
    method: 'POST',
    body: new URLSearchParams({ client_id: credentials.clientId, client_secret: credentials.clientSecret, grant_type: 'client_credentials' }),
  });
  if (typeof token.access_token !== 'string' || !token.access_token) throw new Error('Twitch did not return an application token');
  const headers = { 'Client-ID': credentials.clientId, Authorization: `Bearer ${token.access_token}`, 'Content-Type': 'text/plain', Accept: 'application/json' };
  async function query(endpoint, body) {
    const payload = await read(new URL(endpoint, providers.igdb), { method: 'POST', headers, body });
    if (!Array.isArray(payload)) throw new Error(`IGDB ${endpoint} did not return an array`);
    return payload;
  }
  const records = [];
  const slugs = [...new Set(selected.map((game) => metadata[game.id].igdb.slug))];
  for (const batch of slices(slugs, 75)) {
    if (!batch.every((slug) => IGDB_SLUG.test(slug))) throw new Error('Invalid IGDB slug');
    records.push(...await query('games', `fields id,slug; where slug = (${batch.map((slug) => JSON.stringify(slug)).join(',')}); limit 500;`));
  }
  const times = [];
  for (const batch of slices([...new Set(records.map(({ id }) => id).filter(positiveInt))], 75)) {
    times.push(...await query('game_time_to_beats', `fields game_id,hastily,count; where game_id = (${batch.join(',')}); limit 500;`));
  }
  return matchIgdb(selected, metadata, records, times);
}
