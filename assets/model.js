export const GENRES = {
  fps: 'First-person shooters',
  rpg: 'Role-playing',
  strategy: 'Strategy',
  platform: 'Platform & puzzle',
  openworld: 'Open world',
  horror: 'Horror',
  classics: 'PC classics',
  action: 'Action & stealth',
  jrpg: 'Japanese RPGs',
  simulation: 'Simulation',
  space: 'Space & flight',
  adventure: 'Adventure',
  indie: 'Roguelikes & indie',
  retro: 'Retro console & arcade',
};

export const DEFAULT_FILTERS = { query: '', genre: 'all', status: 'all', sort: 'curated', time: 'all' };
export const STATUSES = ['all', 'queued', 'cleared', 'unplayed'];
const SORTS = ['curated', 'title', 'newest', 'oldest', 'rating', 'time'];
const TIMES = ['all', 'short', 'medium', 'long', 'unknown'];
const HOUR = 3600;
const titleOrder = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

export function normalizeSearch(text) {
  return String(text).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function cleanFilters(filters, hasTimes = true) {
  return {
    query: typeof filters?.query === 'string' ? filters.query.slice(0, 120) : '',
    genre: Object.hasOwn(GENRES, filters?.genre) ? filters.genre : 'all',
    status: STATUSES.includes(filters?.status) ? filters.status : 'all',
    sort: SORTS.includes(filters?.sort) && (hasTimes || filters.sort !== 'time') ? filters.sort : 'curated',
    time: hasTimes && TIMES.includes(filters?.time) ? filters.time : 'all',
  };
}

export function duration(game) {
  return game.group ? null : game.time?.seconds ?? null;
}

export function formatDuration(seconds) {
  if (seconds === null) return 'Unavailable';
  const minutes = Math.round(seconds / 60);
  if (minutes === 0) return 'Under 1 min';
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (!hours) return `${remainder} min`;
  return remainder ? `${hours} h ${remainder} min` : `${hours} h`;
}

export function steamShare(game) {
  return game.steam?.total > 0 ? game.steam.positive / game.steam.total : null;
}

export function indexGames(games) {
  return games.map((game) => ({
    ...game,
    search: normalizeSearch([
      game.title, game.metadata?.title, game.metadata?.year,
      ...(game.metadata?.developers ?? []), game.steam?.name,
      GENRES[game.genre], game.note, game.setup,
    ].filter(Boolean).join(' ')),
  }));
}

function timeMatches(seconds, filter) {
  if (filter === 'all') return true;
  if (filter === 'unknown') return seconds === null;
  if (seconds === null) return false;
  if (filter === 'short') return seconds <= 15 * HOUR;
  if (filter === 'medium') return seconds > 15 * HOUR && seconds <= 45 * HOUR;
  return seconds > 45 * HOUR;
}

function compareValue(first, second, direction) {
  if (first === null) return second === null ? 0 : 1;
  if (second === null) return -1;
  return (first - second) * direction;
}

export function findGames(games, filters, queued, cleared) {
  const words = normalizeSearch(filters.query).split(' ').filter(Boolean);
  const matches = games.filter((game) => {
    if (filters.genre !== 'all' && filters.genre !== game.genre) return false;
    if (filters.status === 'queued' && !queued.has(game.id)) return false;
    if (filters.status === 'cleared' && !cleared.has(game.id)) return false;
    if (filters.status === 'unplayed' && cleared.has(game.id)) return false;
    return timeMatches(duration(game), filters.time) && words.every((word) => game.search.includes(word));
  });
  if (filters.sort === 'curated') return matches;

  const title = (first, second) => titleOrder.compare(first.title, second.title);
  const year = (game) => game.group ? null : game.metadata?.year ?? null;
  const sorters = {
    title,
    newest: (first, second) => compareValue(year(first), year(second), -1),
    oldest: (first, second) => compareValue(year(first), year(second), 1),
    rating: (first, second) => compareValue(steamShare(first), steamShare(second), -1),
    time: (first, second) => compareValue(duration(first), duration(second), 1),
  };
  return matches.sort((first, second) => sorters[filters.sort](first, second) || title(first, second));
}

export function cleanProfile(profile, gameIds, hasTimes) {
  const knownIds = (ids) => Array.isArray(ids) ? [...new Set(ids.filter((id) => gameIds.has(id)))] : [];
  const cleared = knownIds(profile?.cleared);
  const clearedSet = new Set(cleared);
  return {
    version: 2,
    queue: knownIds(profile?.queue).filter((id) => !clearedSet.has(id)),
    cleared,
    selected: gameIds.has(profile?.selected) ? profile.selected : null,
    filters: cleanFilters(profile?.filters, hasTimes),
  };
}

const isId = (id) => typeof id === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) && id.length <= 120;

export function parseBackup(text, gameIds) {
  let backup;
  try { backup = JSON.parse(text); }
  catch { throw new Error('The selected file is not valid JSON.'); }
  if (backup?.format !== 'canon-vault' || backup.version !== 1) throw new Error('This file is not a supported Canon Vault backup.');
  for (const field of ['queue', 'cleared']) {
    if (!Array.isArray(backup[field]) || !backup[field].every(isId)) throw new Error(`The backup has an invalid ${field} list.`);
  }
  const ignored = new Set([...backup.queue, ...backup.cleared].filter((id) => !gameIds.has(id))).size;
  return { ...cleanProfile(backup, gameIds), ignored };
}

export function mergeBackup(profile, backup) {
  const tracked = new Set([...profile.cleared, ...profile.queue]);
  return {
    ...profile,
    queue: [...profile.queue, ...backup.queue.filter((id) => !tracked.has(id))],
    cleared: [...profile.cleared, ...backup.cleared.filter((id) => !tracked.has(id))],
  };
}

export function mixGenres(ids, gamesById) {
  const groups = new Map();
  for (const id of ids) {
    const genre = gamesById.get(id).genre;
    if (!groups.has(genre)) groups.set(genre, { games: [], next: 0 });
    groups.get(genre).games.push(id);
  }
  const mixed = [];
  let previous;
  while (mixed.length < ids.length) {
    const available = [...groups.values()].filter((group) => group.next < group.games.length);
    const alternatives = available.filter((group) => group !== previous);
    const candidates = alternatives.length ? alternatives : available;
    const next = candidates.reduce((best, group) => group.games.length - group.next > best.games.length - best.next ? group : best);
    mixed.push(next.games[next.next++]);
    previous = next;
  }
  return mixed;
}
