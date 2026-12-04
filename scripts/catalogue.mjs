/** Validate editorial data and artwork, then compile browser data from the saved or refreshed snapshot. */
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GENRES } from '../assets/model.js';
import { collectIgdb, collectSteam, collectWiki, positiveInt } from './sources.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const WIKI_ID = /^Q[1-9]\d*$/;
const IGDB_SLUG = /^[a-z0-9][a-z0-9~$-]*$/;
const readJson = async (path) => JSON.parse(await readFile(join(ROOT, path), 'utf8'));

function check(condition, message) {
  if (!condition) throw new Error(message);
}

const isText = (value) => typeof value === 'string' && value.trim().length > 0 && !value.includes('\uFFFD');

async function checkInputs(games, artwork) {
  check(Array.isArray(games) && games.length > 0, 'The editorial catalogue is empty.');
  const ids = new Set();
  for (const game of games) {
    const { id } = game;
    check(typeof id === 'string' && SLUG.test(id) && id.length <= 120 && !ids.has(id), `Invalid or duplicate catalogue ID: ${id}`);
    check(isText(game.title) && isText(game.note) && Object.hasOwn(GENRES, game.genre), `Invalid editorial record for ${id}`);
    check(game.setup === undefined || isText(game.setup), `Invalid setup note for ${id}`);
    if (game.wikidata) check(WIKI_ID.test(game.wikidata.id) && (isText(game.wikidata.page) || isText(game.wikidata.label)), `Invalid Wikidata source for ${id}`);
    if (game.steam) check(positiveInt(game.steam.id) && isText(game.steam.name), `Invalid Steam source for ${id}`);
    ids.add(id);
  }
  const images = await readdir(join(ROOT, 'assets/covers'));
  const expected = new Set(Object.keys(artwork).map((id) => `${id}.webp`));
  for (const image of images) check(expected.delete(image), `Cover ${image} has no artwork record`);
  check(expected.size === 0, `Missing cover files: ${[...expected].join(', ')}`);
  for (const [id, cover] of Object.entries(artwork)) {
    check(ids.has(id) && positiveInt(cover.width) && positiveInt(cover.height), `Invalid cover record for ${id}`);
    check(new URL(cover.source).protocol === 'https:' && (cover.edition === undefined || isText(cover.edition)), `Invalid artwork source for ${id}`);
    const bytes = await readFile(join(ROOT, 'assets/covers', `${id}.webp`));
    check(bytes.length >= 16 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP', `Invalid WebP for ${id}`);
  }
}

function verifySnapshot(games, snapshot) {
  check(snapshot?.version === 1 && snapshot.metadata && snapshot.steam && snapshot.times, 'Unsupported catalogue snapshot.');
  const gamesById = new Map(games.map((game) => [game.id, game]));
  const timestampKeys = { metadata: 'wikidataCheckedAt', steam: 'steamCheckedAt', times: 'igdbCheckedAt' };
  for (const [provider, timestamp] of Object.entries(timestampKeys)) {
    const date = snapshot[timestamp];
    check(date === null ? Object.keys(snapshot[provider]).length === 0 : typeof date === 'string' && Number.isFinite(Date.parse(date)), `Invalid ${provider} verification date`);
    for (const id of Object.keys(snapshot[provider])) check(gamesById.has(id), `Unexpected ${provider} ID ${id}`);
  }
  for (const [id, source] of Object.entries(snapshot.metadata)) {
    const { wikidata } = gamesById.get(id);
    check(wikidata?.id === source.qid && isText(source.title) && (source.year === null || positiveInt(source.year)) && Array.isArray(source.developers) && source.developers.every(isText), `Invalid Wikidata snapshot for ${id}`);
    check(Array.isArray(source.steamIds) && source.steamIds.every(positiveInt) && (source.igdb === null || IGDB_SLUG.test(source.igdb.slug)), `Invalid external IDs in Wikidata snapshot for ${id}`);
  }
  for (const [id, source] of Object.entries(snapshot.steam)) {
    const { steam, group } = gamesById.get(id);
    check(!group && (steam ? steam.id === source.id : snapshot.metadata[id]?.steamIds.includes(source.id)) && positiveInt(source.id) && isText(source.name), `Invalid Steam snapshot for ${id}`);
    check(source.positive === null && source.total === null || [source.positive, source.total].every((count) => Number.isSafeInteger(count) && count >= 0) && source.positive <= source.total, `Invalid Steam ratings for ${id}`);
    if (source.critic) check(Number.isInteger(source.critic.score) && source.critic.score >= 0 && source.critic.score <= 100, `Invalid PC Metascore for ${id}`);
    if (source.release) check((source.release.year === null || positiveInt(source.release.year)) && Array.isArray(source.release.developers) && source.release.developers.every(isText), `Invalid Steam release metadata for ${id}`);
  }
  for (const [id, source] of Object.entries(snapshot.times)) {
    const { group, noTime } = gamesById.get(id);
    const target = snapshot.metadata[id]?.igdb;
    check(!group && !noTime && target?.slug === source.slug && (!target.id || target.id === source.gameId) && [source.gameId, source.seconds, source.count].every(positiveInt), `Invalid IGDB story time for ${id}`);
  }
}

function publishGames(games, artwork, snapshot) {
  return games.map((game) => {
    const { id, title, note, genre, setup, group, wikiScope } = game;
    const wiki = snapshot.metadata[id];
    const steam = snapshot.steam[id] ?? null;
    const art = artwork[id];
    const metadata = game.steam?.storeRelease && steam?.release
      ? { qid: wiki?.qid, title: steam.name, ...steam.release, stage: null, source: 'steam' }
      : wiki && { qid: wiki.qid, title: wiki.title, year: wikiScope ? null : wiki.year, stage: wiki.stage, developers: wikiScope ? [] : wiki.developers, source: 'wikidata' };
    return {
      id, title, note, genre, setup, group: Boolean(group),
      metadata: metadata ?? null,
      wikiScope: wikiScope ?? undefined,
      steam: steam ? { id: steam.id, name: steam.name, positive: steam.positive, total: steam.total, critic: steam.critic, scope: steam.scope } : null,
      time: snapshot.times[id] ?? null,
      cover: art ? { width: art.width, height: art.height, edition: art.edition } : null,
    };
  });
}

function igdbCredentials() {
  const clientId = process.env.IGDB_CLIENT_ID?.trim();
  const clientSecret = process.env.IGDB_CLIENT_SECRET?.trim();
  check(Boolean(clientId) === Boolean(clientSecret), 'Set both IGDB_CLIENT_ID and IGDB_CLIENT_SECRET.');
  return clientId ? { clientId, clientSecret } : null;
}

export async function compileCatalogue(flags = new Set()) {
  for (const flag of flags) check(['--refresh', '--refresh-time', '--write-snapshot'].includes(flag), `Unknown build option: ${flag}`);
  check(!flags.has('--write-snapshot') || flags.has('--refresh') || flags.has('--refresh-time'), '--write-snapshot needs a refresh flag.');
  const [games, artwork, snapshot] = await Promise.all([readJson('data/games.json'), readJson('artwork-sources.json'), readJson('data/snapshot.json')]);
  await checkInputs(games, artwork);

  const fullRefresh = flags.has('--refresh');
  const timeRefresh = flags.has('--refresh-time') || fullRefresh;
  if (fullRefresh) {
    snapshot.metadata = await collectWiki(games);
    snapshot.wikidataCheckedAt = new Date().toISOString();
    console.log(`Wikidata verified ${Object.keys(snapshot.metadata).length} records.`);
    snapshot.steam = await collectSteam(games, snapshot.metadata);
    snapshot.steamCheckedAt = new Date().toISOString();
  }
  if (timeRefresh) {
    const credentials = igdbCredentials();
    if (credentials) {
      snapshot.times = await collectIgdb(games, snapshot.metadata, credentials);
      snapshot.igdbCheckedAt = new Date().toISOString();
      console.log(`IGDB verified ${Object.keys(snapshot.times).length} main-story times.`);
    } else console.log('IGDB credentials are absent. Using any verified times from the checked-in snapshot.');
  }
  verifySnapshot(games, snapshot);
  const catalogue = { version: 1, steamCheckedAt: snapshot.steamCheckedAt, igdbCheckedAt: snapshot.igdbCheckedAt, games: publishGames(games, artwork, snapshot) };
  return { catalogue, snapshot };
}
