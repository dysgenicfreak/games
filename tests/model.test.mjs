import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { cleanFilters, cleanProfile, DEFAULT_FILTERS, duration, findGames, formatDuration, indexGames, mergeBackup, mixGenres, parseBackup } from '../assets/model.js';

const games = indexGames([
  { id: 'half-life', title: 'Half-Life', genre: 'fps', metadata: { year: 1998, developers: ['Valve Corporation'] }, steam: { positive: 96, total: 100 }, time: { seconds: 54000 } },
  { id: 'portal', title: 'Portal / Portal 2', genre: 'platform', group: true, metadata: { year: 2007 }, time: { seconds: 3600 } },
  { id: 'pokemon', title: 'Pokémon', genre: 'rpg', metadata: { year: 1996 }, time: { seconds: 54001 } },
  { id: 'doom', title: 'Doom', genre: 'fps' },
]);
const ids = new Map(games.map((game) => [game.id, game]));
const results = (filters, queue = [], cleared = []) => findGames(games, { ...DEFAULT_FILTERS, ...filters }, new Set(queue), new Set(cleared)).map(({ id }) => id);

test('search folds punctuation and accents and combines status and genre', () => {
  assert.deepEqual(results({ query: 'corporation half life', genre: 'fps' }), ['half-life']);
  assert.deepEqual(results({ query: 'pokemon', status: 'cleared' }, [], ['pokemon']), ['pokemon']);
  assert.deepEqual(results({ status: 'queued' }, ['doom']), ['doom']);
  assert.deepEqual(results({ status: 'unplayed' }, [], ['pokemon']), ['half-life', 'portal', 'doom']);
});

test('duration and year filters keep unknowns and collections distinct', () => {
  assert.deepEqual(results({ time: 'short' }), ['half-life']);
  assert.deepEqual(results({ time: 'medium' }), ['pokemon']);
  assert.deepEqual(results({ time: 'unknown' }), ['portal', 'doom']);
  assert.deepEqual(results({ sort: 'oldest' }), ['pokemon', 'half-life', 'doom', 'portal']);
  assert.deepEqual(results({ sort: 'rating' }), ['half-life', 'doom', 'pokemon', 'portal']);
  assert.equal(duration(games[1]), null);
  assert.equal(formatDuration(3660), '1 h 1 min');
  assert.equal(formatDuration(null), 'Unavailable');
  assert.equal(cleanFilters({ sort: 'time', time: 'short' }, false).sort, 'curated');
});

test('saved records drop unknown and duplicate IDs, with one status per title', () => {
  const profile = cleanProfile({ queue: ['half-life', 'portal', 'half-life', 'old'], cleared: ['half-life', 'pokemon'], selected: 'old' }, ids, false);
  assert.deepEqual(profile.queue, ['portal']);
  assert.deepEqual(profile.cleared, ['half-life', 'pokemon']);
  assert.equal(profile.selected, null);
});

test('backup validation precedes a merge that preserves current statuses and order', () => {
  assert.throws(() => parseBackup('{', ids), /valid JSON/);
  assert.throws(() => parseBackup('{"format":"canon-vault","version":4}', ids), /supported/);
  assert.throws(() => parseBackup('{"format":"canon-vault","version":1,"cleared":[1],"queue":[]}', ids), /cleared list/);
  const backup = parseBackup(JSON.stringify({ format: 'canon-vault', version: 1, queue: ['doom', 'missing', 'half-life'], cleared: ['portal'] }), ids);
  const current = cleanProfile({ cleared: ['half-life'], queue: ['portal'] }, ids, false);
  const result = mergeBackup(current, backup);
  assert.equal(backup.ignored, 1);
  assert.deepEqual(result, { ...current, queue: ['portal', 'doom'] });
});

test('queue mixing preserves every ID and per-genre order', () => {
  assert.deepEqual(mixGenres(['half-life', 'doom', 'portal', 'pokemon'], ids), ['half-life', 'portal', 'doom', 'pokemon']);
  assert.deepEqual(mixGenres(['half-life', 'doom'], ids), ['half-life', 'doom']);
  assert.deepEqual(mixGenres([], ids), []);
});
