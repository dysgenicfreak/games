import { GENRES, DEFAULT_FILTERS, STATUSES, cleanFilters, cleanProfile, duration, findGames, formatDuration, indexGames, mergeBackup, mixGenres, parseBackup, steamShare } from './model.js';

const SAVE_KEY = 'canon_vault_save_v2';
const THEME_KEY = 'canon_vault_theme_v1';
const SHORTCUTS_KEY = 'canon_vault_shortcuts_v1';
const THEMES = ['ember', 'midnight', 'evergreen'];
const PAGE_SIZE = 24;
const MAX_BACKUP_SIZE = 256 * 1024;
const numberFormat = new Intl.NumberFormat('en');
const percentFormat = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 });
const dateFormat = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });
const narrow = matchMedia('(max-width: 62.499rem)');
const catalogueUrl = new URL('../catalogue.json', import.meta.url);
const iconsUrl = new URL('./icons.svg', import.meta.url);
const NS = 'http://www.w3.org/2000/svg';
const VIEWS = {
  library: ['Game library', 'Browse the collection, find your next game, and track what you finish.'],
  queue: ['Play queue', 'Choose what you want to play next and keep your progress together.'],
  arcade: ['Backlog Runner', 'Jump over bugs, collect cartridges, and beat your high score.'],
};
const byId = (id) => document.getElementById(id);

const workspace = byId('workspace');
const grid = byId('game-grid');
const queueList = byId('queue-list');
const search = byId('search');
const inspector = byId('inspector');
const inspectorDialog = byId('inspector-dialog');
const confirmDialog = byId('confirm-dialog');
const helpDialog = byId('help-dialog');
const toast = byId('toast');
const announcements = byId('announcements');

let games = [];
let gameById = new Map();
let profile;
let savedDate;
let timeDate;
let queued = new Set();
let cleared = new Set();
let matches = [];
let visible = 0;
let hasTimes = false;
let view = 'library';
let ready = false;
let loading = false;
let volatileProfile = false;
let inspectorOpener = null;
let detailId = null;
let undoAction;
let toastTimer;
let arcadePromise;
let activateArcade;

function el(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function icon(name) {
  const svg = document.createElementNS(NS, 'svg');
  const use = document.createElementNS(NS, 'use');
  svg.classList.add('icon');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', `${iconsUrl}#${name}`);
  svg.append(use);
  return svg;
}

function presentAction(button, label, iconName) {
  button.replaceChildren(icon(iconName), document.createTextNode(label));
}

function tell(message) {
  announcements.textContent = message;
}

function dismissToast() {
  clearTimeout(toastTimer);
  const returnFocus = toast.contains(document.activeElement);
  toast.hidden = true;
  undoAction = null;
  if (returnFocus) byId('page-title').focus({ preventScroll: true });
}

function announce(message, undo) {
  clearTimeout(toastTimer);
  undoAction = undo;
  byId('undo').hidden = !undo;
  byId('toast-message').textContent = message;
  toast.hidden = false;
  tell(message);
  if (!undo) toastTimer = setTimeout(() => { if (!toast.contains(document.activeElement)) dismissToast(); }, 6000);
}

function storageWarning(message) {
  const warning = byId('storage-warning');
  warning.textContent = message;
  warning.hidden = false;
}

function readStorage(key) {
  let raw;
  try { raw = localStorage.getItem(key); }
  catch {
    storageWarning('Browser storage is blocked. Changes last for this visit.');
    return null;
  }
  try { return JSON.parse(raw); }
  catch {
    storageWarning('Some saved data could not be read. You can import a backup from Play queue.');
    return null;
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    storageWarning('Browser storage is unavailable. Export your progress before leaving.');
    return false;
  }
}

function findProfile() {
  const saved = readStorage(SAVE_KEY);
  if (saved?.version === 2) return cleanProfile(saved, gameById, hasTimes);
  return cleanProfile({ queue: readStorage('canon_vault_queue_v1'), cleared: readStorage('canon_vault_cleared_v1') }, gameById, hasTimes);
}

function updateProfile(next) {
  profile = next;
  queued = new Set(profile.queue);
  cleared = new Set(profile.cleared);
}

function changeProfile(change) {
  const latest = volatileProfile ? profile : findProfile();
  latest.selected ??= profile.selected;
  updateProfile(cleanProfile(change(latest), gameById, hasTimes));
  volatileProfile = !writeStorage(SAVE_KEY, profile);
}

function stateOf(id) {
  if (cleared.has(id)) return 'cleared';
  return queued.has(id) ? 'queued' : '';
}

function setStatusLabel(badge, state) {
  if (badge.dataset.state === state) return;
  badge.dataset.state = state;
  badge.hidden = !state;
  if (state) badge.replaceChildren(icon(state === 'cleared' ? 'check' : 'bookmark'), document.createTextNode(state === 'cleared' ? 'Cleared' : 'Queued'));
}

function cover(game, eager = false) {
  const frame = el('span', 'cover-frame');
  frame.setAttribute('aria-hidden', 'true');
  const fallback = el('span', 'cover-fallback');
  fallback.append(icon('library'), el('span', null, 'Cover unavailable'));
  frame.append(fallback);
  if (!game.cover) return frame;
  fallback.hidden = true;

  const image = el('img', 'cover-image');
  const { width, height } = game.cover;
  image.classList.toggle('contain', Math.abs(width / height - 2 / 3) > 0.1);
  image.width = width;
  image.height = height;
  image.alt = '';
  image.loading = eager ? 'eager' : 'lazy';
  image.decoding = 'async';
  image.addEventListener('error', () => {
    image.remove();
    fallback.hidden = false;
  }, { once: true });
  image.src = new URL(`./covers/${game.id}.webp`, import.meta.url).href;
  frame.append(image);
  return frame;
}

function stampCard(card, game) {
  const { id, title } = game;
  const status = stateOf(id);
  const selected = id === profile.selected;
  card.dataset.selected = String(selected);
  card.dataset.state = status;
  const select = card.querySelector('[data-action="select"]');
  select.setAttribute('aria-pressed', String(selected));
  if (status) select.setAttribute('aria-description', status === 'cleared' ? 'Cleared' : 'In play queue');
  else select.removeAttribute('aria-description');
  const queueButton = card.querySelector('[data-action="queue"]');
  if (queueButton) {
    queueButton.setAttribute('aria-pressed', String(status === 'queued'));
    queueButton.title = status === 'queued' ? 'Remove from queue' : 'Add to queue';
    setStatusLabel(card.querySelector('.card-status'), status);
    queueButton.setAttribute('aria-label', `Queue ${title}`);
  }
}

function iconButton(name, label, action) {
  const button = el('button', 'button button-icon');
  button.type = 'button';
  button.dataset.action = action;
  button.title = label;
  button.setAttribute('aria-label', label);
  button.append(icon(name));
  return button;
}

function cardText(game, secondary) {
  const body = el('span', 'card-text');
  const meta = el('span', 'card-meta');
  const year = game.group ? 'Collection' : game.metadata?.year ?? 'Year unavailable';
  meta.append(el('span', null, year), el('span', null, secondary));
  body.append(el('span', 'card-title', game.title), meta);
  return body;
}

function makeCard(game, index) {
  const card = el('li', 'game-card');
  card.dataset.game = game.id;
  const select = el('button', 'card-select');
  select.type = 'button';
  select.dataset.action = 'select';
  const art = cover(game, index < 4);
  const badge = el('span', 'status-pill card-status');
  badge.hidden = true;
  art.append(badge);
  select.append(art, cardText(game, GENRES[game.genre]));

  const button = iconButton('bookmark', `Queue ${game.title}`, 'queue');
  button.classList.add('card-queue');
  card.append(select, button);
  stampCard(card, game);
  return card;
}

function refreshCards() {
  for (const list of [grid, queueList]) {
    for (const card of list.children) stampCard(card, gameById.get(card.dataset.game));
  }
}

function updateResultsCount() {
  const total = matches.length;
  byId('result-count').textContent = visible < total
    ? `${numberFormat.format(visible)} of ${numberFormat.format(total)} games`
    : `${numberFormat.format(total)} ${total === 1 ? 'game' : 'games'}`;
  byId('more-row').hidden = visible >= total;
  byId('random').disabled = matches.every((game) => cleared.has(game.id));
}

function showMore() {
  const first = visible;
  visible = Math.min(visible + PAGE_SIZE, matches.length);
  grid.append(...matches.slice(first, visible).map((game, index) => makeCard(game, first + index)));
  updateResultsCount();
  return grid.children[first]?.querySelector('[data-action="select"]');
}

function renderLibrary(retainVisible = false) {
  const limit = retainVisible ? Math.max(PAGE_SIZE, visible) : PAGE_SIZE;
  matches = findGames(games, profile.filters, queued, cleared);
  visible = Math.min(limit, matches.length);
  grid.replaceChildren(...matches.slice(0, visible).map(makeCard));
  byId('results-empty').hidden = matches.length > 0;
  if (profile.filters.status === 'cleared' && !cleared.size) {
    byId('empty-title').textContent = 'No cleared games yet';
    byId('empty-message').textContent = 'Mark a game cleared to add it to this view.';
  } else if (profile.filters.status === 'queued' && !queued.size) {
    byId('empty-title').textContent = 'No queued games yet';
    byId('empty-message').textContent = 'Use the bookmark button to add a game to your queue.';
  } else {
    byId('empty-title').textContent = 'No matching games';
    byId('empty-message').textContent = 'Try another search or clear the filters.';
  }
  updateResultsCount();
}

function setOptionalText(element, text) {
  element.textContent = text ?? '';
  element.hidden = !text;
}

function setFact(element, text, unavailable = 'Unavailable') {
  element.toggleAttribute('data-missing', text === null);
  element.textContent = text ?? unavailable;
}

function addSource(list, label, url) {
  const item = el('li');
  const link = el('a', null, label);
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  item.append(link);
  list.append(item);
}

function updateInspectorStatus(game) {
  const status = stateOf(game.id);
  setStatusLabel(byId('detail-status'), status);
  const queue = byId('detail-queue');
  const clear = byId('detail-clear');
  const isQueued = status === 'queued';
  const isCleared = status === 'cleared';
  queue.setAttribute('aria-pressed', String(isQueued));
  clear.setAttribute('aria-pressed', String(isCleared));
  const queueLabel = isQueued ? 'In play queue' : 'Add to queue';
  const clearLabel = isCleared ? 'Cleared' : 'Mark cleared';
  queue.setAttribute('aria-label', `${queueLabel}, ${game.title}`);
  clear.setAttribute('aria-label', `${clearLabel}, ${game.title}`);
  presentAction(queue, queueLabel, isQueued ? 'check' : 'bookmark');
  presentAction(clear, clearLabel, 'check');
}

function renderInspector() {
  const game = gameById.get(profile.selected);
  if (!game) return;
  updateInspectorStatus(game);
  if (detailId === game.id) return;
  detailId = game.id;
  const { metadata, steam, time, group } = game;
  byId('detail-cover').replaceChildren(cover(game, true));
  byId('detail-genre').textContent = GENRES[game.genre];
  byId('detail-title').textContent = game.title;
  byId('detail-note').textContent = game.note;
  const byline = byId('detail-byline');
  const release = metadata?.year ? `${metadata.year}${metadata.stage ? ` · ${metadata.stage}` : ''}` : 'Release year unavailable';
  byline.replaceChildren(el('span', null, group ? 'Collection' : release));
  if (!group && metadata?.developers?.length) {
    const studios = el('span');
    metadata.developers.forEach((name, index) => {
      if (index) studios.append(document.createTextNode(', '));
      const link = el('a', null, name);
      link.href = `#library?studio=${encodeURIComponent(name)}`;
      studios.append(link);
    });
    byline.append(studios);
  } else if (!group) {
    byline.append(el('span', null, 'Developer unavailable'));
  }

  const seconds = duration(game);
  const share = steamShare(game);
  setFact(byId('detail-time'), seconds === null ? null : formatDuration(seconds), group ? 'Unavailable for set' : 'Unavailable');
  setFact(byId('detail-rating'), share === null ? null : `${percentFormat.format(share)} positive`, steam?.total === 0 ? 'No reviews' : 'Unavailable');
  byId('critic-fact').hidden = !steam?.critic;
  setFact(byId('detail-critic'), steam?.critic ? `${steam.critic.score}/100` : null);
  const scope = [];
  if (group && metadata) scope.push(`Release record is for ${metadata.title}.`);
  if (steam?.scope) scope.push(`Steam ratings apply to ${steam.name}.`);
  if (metadata?.source === 'steam') scope.push('Release details are for the Steam edition.');
  setOptionalText(byId('detail-scope'), scope.join(' '));

  const links = byId('source-links');
  links.replaceChildren();
  if (metadata?.qid) addSource(links, game.wikiScope ? `${game.wikiScope} · Wikidata` : `Wikidata ${metadata.qid}`, `https://www.wikidata.org/wiki/${metadata.qid}`);
  if (steam) addSource(links, `Steam app ${steam.id}`, `https://store.steampowered.com/app/${steam.id}/`);
  if (time) addSource(links, `IGDB ${time.gameId}`, `https://www.igdb.com/games/${time.slug}`);
  if (!metadata && !steam && !time) links.append(el('li', null, 'Source record unavailable.'));
  setOptionalText(byId('detail-setup'), game.setup ? `Setup note · ${game.setup}` : null);
  const review = share === null ? null : `${numberFormat.format(steam.total)} Steam-purchaser reviews${savedDate ? `, checked ${savedDate}` : ''}.`;
  setOptionalText(byId('detail-review-date'), review);
  setOptionalText(byId('detail-time-source'), time ? `${numberFormat.format(time.count)} IGDB time submissions${timeDate ? `, checked ${timeDate}` : ''}.` : null);
  setOptionalText(byId('detail-cover-source'), game.cover?.edition ? `Cover art · ${game.cover.edition}` : null);
  byId('detail-sources').open = false;
}

function selectGame(game, opener) {
  if (profile.selected !== game.id) {
    changeProfile((draft) => ({ ...draft, selected: game.id }));
    refreshCards();
    renderInspector();
  }
  if (narrow.matches && !inspectorDialog.open) {
    inspectorOpener = opener;
    inspectorDialog.append(inspector);
    byId('close-inspector').hidden = false;
    inspectorDialog.showModal();
    byId('detail-title').focus({ preventScroll: true });
  } else if (!narrow.matches) {
    tell(`Selected ${game.title}.`);
  }
}

function unmountInspector() {
  byId('inspector-dock').append(inspector);
  byId('close-inspector').hidden = true;
}

function describeQueue(ids) {
  let seconds = 0;
  let unknown = 0;
  for (const id of ids) {
    const length = duration(gameById.get(id));
    if (length === null) unknown++;
    else seconds += length;
  }
  if (!ids.length) return 'No games queued';
  const count = `${numberFormat.format(ids.length)} ${ids.length === 1 ? 'game' : 'games'}`;
  if (unknown === ids.length) return `${count} · Main-story times unavailable`;
  return `${count} · ${formatDuration(seconds)} of known story time${unknown ? ` · ${unknown} without times` : ''}`;
}

function queueRow(id, index, length) {
  const game = gameById.get(id);
  const row = el('li', 'queue-row');
  row.dataset.game = id;
  const select = el('button', 'queue-game');
  select.type = 'button';
  select.dataset.action = 'select';
  const time = duration(game);
  select.append(el('span', 'queue-position', index + 1), cover(game), cardText(game, time === null ? 'Time unavailable' : formatDuration(time)));
  const actions = el('div', 'queue-row-actions');
  const up = iconButton('up', `Move ${game.title} up`, 'up');
  const down = iconButton('down', `Move ${game.title} down`, 'down');
  up.disabled = index === 0;
  down.disabled = index === length - 1;
  actions.append(up, down, iconButton('close', `Remove ${game.title} from queue`, 'remove'));
  row.append(select, actions);
  stampCard(row, game);
  return row;
}

function renderQueue() {
  const ids = profile.queue;
  queueList.replaceChildren(...ids.map((id, index) => queueRow(id, index, ids.length)));
  byId('queue-summary').textContent = describeQueue(ids);
  byId('queue-empty').hidden = ids.length > 0;
  byId('queue-tools').hidden = ids.length === 0;
  byId('mix-queue').disabled = ids.length < 2;
  byId('copy-fallback').hidden = true;
}

function renderProgress() {
  byId('progress-count').textContent = `${numberFormat.format(cleared.size)} / ${numberFormat.format(games.length)}`;
  setOptionalText(byId('nav-count'), queued.size ? numberFormat.format(queued.size) : null);
}

function renderAfterTrackingChange(forceLibrary = false) {
  const active = document.activeElement;
  const activeList = [grid, queueList].find((list) => list.contains(active));
  const activeId = activeList && active.closest('[data-game]')?.dataset.game;
  const status = profile.filters.status;
  if (status === 'all' && !forceLibrary) {
    refreshCards();
    updateResultsCount();
  } else renderLibrary(true);
  if (view === 'queue') renderQueue();
  renderInspector();
  renderProgress();
  if (activeId && !active.isConnected) actionFocus(activeList, activeId, active.dataset.action);
}

function actionFocus(list, id, action) {
  const item = [...list.children].find((row) => row.dataset.game === id);
  const target = item?.querySelector(`[data-action="${action ?? 'select'}"]:enabled`) ?? item?.querySelector('[data-action="select"]');
  (target ?? (list === grid ? search : byId('queue-heading'))).focus({ preventScroll: true });
}

function track(id, action) {
  const oldFilters = profile.filters;
  let status;
  let wasOn;
  changeProfile((draft) => {
    const field = action === 'clear' ? 'cleared' : 'queue';
    const opposite = field === 'queue' ? 'cleared' : 'queue';
    wasOn = draft[field].includes(id);
    status = field === 'queue' ? 'Queued' : 'Cleared';
    if (wasOn) return { ...draft, [field]: draft[field].filter((entry) => entry !== id) };
    return { ...draft, [field]: [...draft[field], id], [opposite]: draft[opposite].filter((entry) => entry !== id) };
  });
  syncFilters();
  renderAfterTrackingChange(JSON.stringify(oldFilters) !== JSON.stringify(profile.filters));
  return wasOn ? status === 'Queued' ? 'Removed from queue.' : 'Cleared mark removed.' : status === 'Queued' ? 'Added to play queue.' : 'Marked cleared.';
}

function syncFilters() {
  const filters = profile.filters;
  if (search.value !== filters.query) search.value = filters.query;
  byId('genre').value = filters.genre;
  byId('sort').value = filters.sort;
  byId('time').value = filters.time;
  for (const button of workspace.querySelectorAll('button[data-status]')) button.setAttribute('aria-pressed', String(button.dataset.status === filters.status));
  byId('reset').hidden = Object.keys(DEFAULT_FILTERS).every((key) => DEFAULT_FILTERS[key] === filters[key]);
}

function changeFilters(partial, replace = false) {
  changeProfile((draft) => ({ ...draft, filters: cleanFilters({ ...(replace ? DEFAULT_FILTERS : draft.filters), ...partial }, hasTimes) }));
  syncFilters();
  renderLibrary();
}

function resetFilters() {
  changeFilters(DEFAULT_FILTERS, true);
  search.focus();
}

function randomPick() {
  const choices = matches.filter((game) => !cleared.has(game.id));
  if (!choices.length) return;
  const otherChoices = choices.filter((game) => game.id !== profile.selected);
  const pool = otherChoices.length ? otherChoices : choices;
  const game = pool[Math.floor(Math.random() * pool.length)];
  selectGame(game, byId('random'));
}

function setTheme(theme) {
  if (!THEMES.includes(theme)) return;
  document.documentElement.dataset.theme = theme;
  byId('theme').value = theme;
}

function changeView(focus = true) {
  const [route, query] = location.hash.slice(1).split('?');
  if (route === 'main' && focus) return;
  const aliases = { 'vault-section': 'library', 'ticket-section': 'queue', 'arcade-section': 'arcade', 'guides-section': 'library' };
  const canonical = Object.hasOwn(aliases, route) ? aliases[route] : route;
  view = Object.hasOwn(VIEWS, canonical) ? canonical : 'library';
  const [title, description] = VIEWS[view];
  document.title = `${title} | Canon Vault`;
  byId('page-title').textContent = title;
  byId('page-description').textContent = description;
  byId('progress-card').hidden = !ready || view === 'arcade';
  workspace.dataset.view = view;
  for (const name of Object.keys(VIEWS)) byId(`${name}-view`).hidden = name !== view;
  byId('inspector-dock').hidden = view === 'arcade';
  for (const link of document.querySelectorAll('.main-nav [data-view]')) {
    if (link.dataset.view === view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (inspectorDialog.open) inspectorDialog.close('navigation');
  if (ready && view === 'library' && query) {
    const params = new URLSearchParams(query);
    const status = params.get('status');
    const studio = params.get('studio');
    if (STATUSES.includes(status) || studio) changeFilters({ status, query: studio }, true);
  }
  if (view === 'queue' && ready) {
    if (profile.queue.length && !queued.has(profile.selected)) {
      changeProfile((draft) => ({ ...draft, selected: draft.queue[0] ?? draft.selected }));
      refreshCards();
      renderInspector();
    }
    renderQueue();
  }
  activateArcade?.(view === 'arcade' && ready);
  if (view === 'arcade' && ready && !arcadePromise) {
    arcadePromise = import('./arcade.js').then(({ initArcade }) => {
      if (arcadePromise) activateArcade = initArcade({ readStorage, writeStorage, announce });
      activateArcade?.(view === 'arcade');
    }).catch(() => {
      arcadePromise = null;
      byId('crt-hint-text').textContent = 'The arcade could not load. Return here to retry.';
    });
  }
  if (focus) {
    window.scrollTo(0, 0);
    byId('page-title').focus({ preventScroll: true });
  }
}

async function confirmAction(title, message, label) {
  byId('confirm-title').textContent = title;
  byId('confirm-message').textContent = message;
  byId('confirm-action').textContent = label;
  confirmDialog.returnValue = 'cancel';
  const choice = new Promise((resolve) => confirmDialog.addEventListener('close', () => resolve(confirmDialog.returnValue === 'confirm'), { once: true }));
  confirmDialog.showModal();
  return choice;
}

function undoQueueOrder(previous) {
  changeProfile((draft) => {
    const remaining = new Set(draft.queue);
    return { ...draft, queue: [...previous.filter((id) => remaining.delete(id)), ...remaining] };
  });
  renderAfterTrackingChange();
  announce('Previous play order restored.');
}

function moveQueueItem(id, direction) {
  changeProfile((draft) => {
    const order = [...draft.queue];
    const from = order.indexOf(id);
    const to = from + direction;
    if (from < 0 || to < 0 || to >= order.length) return draft;
    [order[from], order[to]] = [order[to], order[from]];
    return { ...draft, queue: order };
  });
  renderQueue();
  actionFocus(queueList, id, direction < 0 ? 'up' : 'down');
  tell(`${gameById.get(id).title} moved to position ${profile.queue.indexOf(id) + 1}.`);
}

async function importBackup(file) {
  if (file.size > MAX_BACKUP_SIZE) {
    announce('Choose a Canon Vault JSON backup under 256 KB.');
    return;
  }
  let backup;
  try { backup = parseBackup(await file.text(), gameById); }
  catch (error) {
    announce(error instanceof DOMException ? 'The file could not be read. Choose it again.' : error.message);
    return;
  }
  const extra = backup.ignored ? ` ${backup.ignored} ${backup.ignored === 1 ? 'title is' : 'titles are'} outside this catalogue and will be skipped.` : '';
  const message = `Merge ${backup.queue.length} queued and ${backup.cleared.length} cleared games. Current statuses and queue order take priority.${extra}`;
  if (!await confirmAction('Import this backup?', message, 'Merge backup')) return;
  let added;
  changeProfile((draft) => {
    const merged = mergeBackup(draft, backup);
    added = merged.queue.length + merged.cleared.length - draft.queue.length - draft.cleared.length;
    return merged;
  });
  renderAfterTrackingChange();
  announce(`Backup merged. ${added} ${added === 1 ? 'game' : 'games'} added.`);
}

async function loadCatalogue() {
  if (loading) return;
  loading = true;
  byId('catalogue-state').hidden = false;
  byId('retry').hidden = true;
  byId('load-title').textContent = 'Loading the catalogue';
  byId('load-message').textContent = 'Reading the local catalogue snapshot.';
  try {
    const response = await fetch(catalogueUrl, { signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error(`Catalogue request returned ${response.status}`);
    const catalogue = await response.json();
    if (catalogue.version !== 1 || !Array.isArray(catalogue.games) || !catalogue.games.length) throw new Error('Invalid catalogue');
    games = indexGames(catalogue.games);
    gameById = new Map(games.map((game) => [game.id, game]));
    hasTimes = games.some((game) => duration(game) !== null);
    savedDate = catalogue.steamCheckedAt ? dateFormat.format(new Date(catalogue.steamCheckedAt)) : null;
    timeDate = catalogue.igdbCheckedAt ? dateFormat.format(new Date(catalogue.igdbCheckedAt)) : null;
    document.querySelector('[data-time-option]').hidden = !hasTimes;
    byId('time-control').hidden = !hasTimes;
    byId('genre').replaceChildren(new Option('All genres', 'all'), ...Object.entries(GENRES).map(([value, name]) => new Option(name, value)));
    const stored = findProfile();
    stored.selected ??= games[0].id;
    updateProfile(stored);
    ready = true;
    syncFilters();
    renderLibrary();
    renderInspector();
    renderProgress();
    changeView(false);
    workspace.hidden = false;
    if (byId('catalogue-state').contains(document.activeElement) || document.activeElement === document.body && byId('retry').dataset.attempted) {
      byId('page-title').focus({ preventScroll: true });
    }
    byId('catalogue-state').hidden = true;
  } catch {
    ready = false;
    byId('load-title').textContent = 'The catalogue could not load';
    byId('load-message').textContent = 'Try again. If it still fails, reload the page or check that the site build includes catalogue.json.';
    byId('retry').hidden = false;
    if (byId('retry').dataset.attempted) byId('retry').focus();
  } finally {
    loading = false;
  }
}

function setShortcuts(enabled) {
  byId('shortcuts-enabled').checked = enabled;
  for (const [id, key] of [['search', '/'], ['random', 'R'], ['open-help', 'Shift+/']]) {
    if (enabled) byId(id).setAttribute('aria-keyshortcuts', key);
    else byId(id).removeAttribute('aria-keyshortcuts');
  }
}

setShortcuts(readStorage(SHORTCUTS_KEY) !== false);
byId('shortcuts-enabled').addEventListener('change', (event) => {
  setShortcuts(event.target.checked);
  writeStorage(SHORTCUTS_KEY, event.target.checked);
});

byId('theme').value = document.documentElement.dataset.theme;
byId('theme').addEventListener('change', (event) => {
  const theme = event.target.value;
  setTheme(theme);
  try { localStorage.setItem(THEME_KEY, theme); }
  catch { storageWarning('Browser storage is unavailable. Your theme lasts for this visit.'); }
});
window.addEventListener('storage', (event) => {
  if (event.key === THEME_KEY || event.key === null) setTheme(event.newValue ?? 'ember');
  if (event.key === SHORTCUTS_KEY || event.key === null) setShortcuts(readStorage(SHORTCUTS_KEY) !== false);
  if (!ready || volatileProfile || (event.key !== SAVE_KEY && event.key !== null)) return;
  updateProfile(findProfile());
  profile.selected ??= games[0].id;
  syncFilters();
  renderAfterTrackingChange(true);
});
window.addEventListener('hashchange', () => changeView());
document.querySelector('.skip-link').addEventListener('click', (event) => {
  event.preventDefault();
  byId('main').focus();
});
for (const link of document.querySelectorAll('a[href^="#library?"]')) {
  link.addEventListener('click', () => { if (location.hash === link.hash) changeView(); });
}
byId('detail-byline').addEventListener('click', (event) => {
  const link = event.target.closest('a');
  if (link && location.hash === link.hash) changeView();
});
byId('filters').addEventListener('submit', (event) => event.preventDefault());
search.addEventListener('input', () => changeFilters({ query: search.value }));
for (const field of ['genre', 'sort', 'time']) byId(field).addEventListener('change', (event) => changeFilters({ [field]: event.target.value }));
for (const button of workspace.querySelectorAll('button[data-status]')) button.addEventListener('click', () => changeFilters({ status: button.dataset.status }));
byId('reset').addEventListener('click', resetFilters);
byId('empty-reset').addEventListener('click', resetFilters);
byId('random').addEventListener('click', randomPick);
byId('more-games').addEventListener('click', () => showMore()?.focus());
byId('retry').addEventListener('click', () => { byId('retry').dataset.attempted = 'true'; void loadCatalogue(); });

function handleGameClick(event, list) {
  const button = event.target.closest('button[data-action]');
  if (!button || !list.contains(button)) return;
  const row = button.closest('[data-game]');
  const { game: id } = row.dataset;
  const game = gameById.get(id);
  const action = button.dataset.action;
  if (action === 'select') selectGame(game, button);
  else if (action === 'up' || action === 'down') moveQueueItem(id, action === 'up' ? -1 : 1);
  else {
    const fallbackId = row.nextElementSibling?.dataset.game ?? row.previousElementSibling?.dataset.game;
    const message = track(id, 'queue');
    if (!button.isConnected) actionFocus(list, list === queueList ? fallbackId : id, action);
    announce(message);
  }
}

grid.addEventListener('click', (event) => handleGameClick(event, grid));
queueList.addEventListener('click', (event) => handleGameClick(event, queueList));
byId('detail-queue').addEventListener('click', () => announce(track(profile.selected, 'queue')));
byId('detail-clear').addEventListener('click', () => announce(track(profile.selected, 'clear')));
byId('close-inspector').addEventListener('click', () => inspectorDialog.close());
inspectorDialog.addEventListener('close', () => {
  unmountInspector();
  if (inspectorDialog.returnValue === 'navigation') {
    inspectorDialog.returnValue = '';
    return;
  }
  const fallback = view === 'queue' ? byId('queue-heading') : search;
  (inspectorOpener?.isConnected ? inspectorOpener : fallback).focus({ preventScroll: true });
  inspectorOpener = null;
});
narrow.addEventListener('change', () => { if (!narrow.matches && inspectorDialog.open) inspectorDialog.close(); });

byId('mix-queue').addEventListener('click', () => {
  let previous;
  changeProfile((draft) => {
    previous = draft.queue;
    return { ...draft, queue: mixGenres(draft.queue, gameById) };
  });
  const changed = previous.some((id, index) => id !== profile.queue[index]);
  renderQueue();
  announce(changed ? 'Queue mixed by genre.' : 'Queue already alternates genres where possible.', changed ? () => undoQueueOrder(previous) : null);
});
byId('clear-queue').addEventListener('click', async () => {
  if (!await confirmAction('Clear the play queue?', 'This removes all games from the queue. Cleared games stay in your library.', 'Clear queue')) return;
  let previous;
  changeProfile((draft) => {
    previous = draft.queue;
    return { ...draft, queue: [] };
  });
  renderAfterTrackingChange();
  byId('queue-heading').focus({ preventScroll: true });
  announce('Queue cleared.', () => {
    changeProfile((draft) => ({ ...draft, queue: [...new Set([...previous, ...draft.queue])] }));
    renderAfterTrackingChange();
    announce('Queue restored.');
  });
});
byId('copy-queue').addEventListener('click', async () => {
  const text = profile.queue.map((id, index) => `${index + 1}. ${gameById.get(id).title}`).join('\n');
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    announce('Play queue copied.');
  } catch {
    const fallback = byId('copy-fallback');
    fallback.value = text;
    fallback.hidden = false;
    fallback.select();
    announce('Select and copy the queue text.');
  }
});
byId('export').addEventListener('click', () => {
  const { queue, cleared } = profile;
  const backup = JSON.stringify({ format: 'canon-vault', version: 1, queue, cleared }, null, 2);
  const url = URL.createObjectURL(new Blob([backup], { type: 'application/json' }));
  const link = el('a');
  link.href = url;
  link.download = 'canon-vault-backup.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  announce('Backup exported.');
});
byId('import').addEventListener('click', () => byId('import-file').click());
byId('import-file').addEventListener('change', (event) => {
  const [file] = event.target.files;
  event.target.value = '';
  if (file) void importBackup(file);
});
byId('undo').addEventListener('click', () => undoAction?.());
byId('dismiss-toast').addEventListener('click', dismissToast);
byId('open-help').addEventListener('click', () => helpDialog.showModal());
document.addEventListener('keydown', (event) => {
  if (!byId('shortcuts-enabled').checked || event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || document.querySelector('dialog[open]')) return;
  if (event.target.closest('input, select, textarea, [contenteditable], canvas')) return;
  if (event.key === '?') {
    event.preventDefault();
    helpDialog.showModal();
  } else if (event.key === '/' && ready) {
    event.preventDefault();
    if (view !== 'library') {
      location.hash = 'library';
      window.addEventListener('hashchange', () => search.focus(), { once: true });
    } else search.focus();
  } else if (event.key.toLowerCase() === 'r' && view === 'library' && ready) {
    event.preventDefault();
    randomPick();
  }
});

changeView(false);
void loadCatalogue();
