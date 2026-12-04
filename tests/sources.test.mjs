import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { collectIgdb, collectSteamGame, matchIgdb, steamSummary, wikiRecord } from '../scripts/sources.mjs';

const snak = (value) => ({ snaktype: 'value', datavalue: { value } });
const statement = (value, qualifiers) => ({ rank: 'normal', mainsnak: snak(value), qualifiers });
const time = (year) => ({ time: `+${year}-01-01T00:00:00Z`, precision: 11 });

test('Wikidata identity checks keep full releases separate from early access', () => {
  const game = { wikidata: { id: 'Q123', page: 'Sample game (video game)' } };
  const entity = {
    id: 'Q123', sitelinks: { enwiki: { title: game.wikidata.page } },
    claims: {
      P577: [statement(time(2015), { P3831: [snak({ id: 'Q17042291' })] }), statement(time(2019), { P3831: [snak({ id: 'Q116856827' })] })],
      P178: [statement({ id: 'Q456' }), statement({ id: 'Q789' }, { P400: [snak({ id: 'Q11' })] })],
      P1733: [statement('20')],
      P5794: [statement('sample-game', { P9043: [snak('2')] }), statement('sample-game-deluxe')],
    },
  };
  const record = wikiRecord(game, entity);
  assert.equal(record.year, 2019);
  assert.deepEqual(record.studioIds, ['Q456']);
  assert.deepEqual(record.igdb, { slug: 'sample-game', id: 2 });
  assert.equal(wikiRecord(game, { ...entity, id: 'Q124' }), null);
  assert.equal(wikiRecord(game, { ...entity, sitelinks: { enwiki: { title: 'Different game' } } }), null);
});

test('Steam summaries reject inconsistent totals and preserve a genuine zero', () => {
  const summary = (positive, negative, total) => ({ response: { query_summary: { total_positive: positive, total_negative: negative, total_reviews: total } } });
  assert.equal(steamSummary(summary(6, 3, 10)), null);
  assert.deepEqual(steamSummary(summary(0, 0, 0)), { positive: 0, total: 0 });
});

test('Steam verifies the app type, ID and edition before fetching user ratings', async () => {
  const calls = [];
  const sample = { id: 'game', title: 'Game', steam: { id: 20, name: 'Game: Special Edition', scope: true } };
  const app = { steam_appid: 20, type: 'game', name: 'Game™: Special Edition', metacritic: { score: 85, url: 'https://www.metacritic.com/game/pc/game' } };
  const unmatched = await collectSteamGame(sample, null, async (url) => {
    calls.push(url);
    return { 20: { data: { ...app, name: 'Game II: Special Edition' } } };
  });
  assert.equal(unmatched, null);
  assert.equal(calls.length, 1);
  const verified = await collectSteamGame(sample, null, async (url) => {
    if (url.pathname === '/api/appdetails') return { 20: { data: app } };
    assert.deepEqual(JSON.parse(url.searchParams.get('input_json')), { appid: 20, filter: 1, num_per_page: 1, languages: ['all'], purchase_type: 0, review_type: 0 });
    return { response: { query_summary: { total_positive: 9, total_negative: 1, total_reviews: 10 } } };
  });
  assert.deepEqual(verified, { id: 20, name: app.name, scope: true, critic: { score: 85 }, release: null, positive: 9, total: 10 });
});

test('IGDB matches the right slug and game ID and rejects invalid or grouped times', () => {
  const games = [{ id: 'original' }, { id: 'wrong' }, { id: 'group', group: true }, { id: 'zero' }];
  const metadata = {
    original: { igdb: { slug: 'original', id: 11 } }, wrong: { igdb: { slug: 'wrong', id: 999 } },
    group: { igdb: { slug: 'original', id: 11 } }, zero: { igdb: { slug: 'zero', id: 13 } },
  };
  const records = [{ id: 11, slug: 'original' }, { id: 12, slug: 'wrong' }, { id: 13, slug: 'zero' }];
  const times = [{ game_id: 11, hastily: 23400, normally: 30000, count: 4 }, { game_id: 12, hastily: 4000, count: 4 }, { game_id: 13, hastily: 0, count: 12 }];
  assert.deepEqual(matchIgdb(games, metadata, records, times), { original: { gameId: 11, slug: 'original', seconds: 23400, count: 4 } });
  assert.deepEqual(matchIgdb(games, metadata, records, [...times, times[0]]), {});
});

test('IGDB fetches an app token, verifies identity and reads only the main-story field', async () => {
  const games = [{ id: 'sample' }];
  const metadata = { sample: { igdb: { slug: 'example', id: 12 } } };
  const credentials = { clientId: 'fixture-client', clientSecret: 'fixture-secret' };
  const calls = [];
  const result = await collectIgdb(games, metadata, credentials, async (url, options) => {
    const path = new URL(url).pathname;
    calls.push(path);
    if (path === '/oauth2/token') {
      assert.equal(options.body.get('grant_type'), 'client_credentials');
      assert.equal(options.body.get('client_secret'), credentials.clientSecret);
      return { access_token: 'fixture-token' };
    }
    assert.equal(options.headers.Authorization, 'Bearer fixture-token');
    assert.equal(options.headers['Client-ID'], credentials.clientId);
    if (path.endsWith('/games')) {
      assert.match(options.body, /slug = \("example"\)/);
      return [{ id: 12, slug: 'example' }];
    }
    assert.match(options.body, /fields game_id,hastily,count;/);
    return [{ game_id: 12, hastily: 7200, normally: 15000, count: 3 }];
  });
  assert.deepEqual(calls, ['/oauth2/token', '/v4/games', '/v4/game_time_to_beats']);
  assert.deepEqual(result, { sample: { gameId: 12, slug: 'example', seconds: 7200, count: 3 } });
  assert.doesNotMatch(JSON.stringify(result), /fixture/);
});
