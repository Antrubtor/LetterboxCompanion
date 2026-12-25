/**
 * Letterboxd Companion: options page (options.html). Sites the browser lets the extension use, and a
 * backup of what you made yourself: switches, series progress, best friends, watchlist tags.
 */
'use strict';

const storage = chrome.storage.local;
const BACKUP_APP = 'letterboxd-companion';
const LEVELS = ['ratings', 'series', 'default', 'allSeries', 'full', 'everything'];
const SITES = [
    { name: 'letterboxd.com', why: 'where the extension\'s features run', origins: ['*://letterboxd.com/*', '*://*.letterboxd.com/*'] },
    { name: 'datasets.imdbws.com', why: 'IMDb\'s public files: ratings, series and episodes', origins: ['https://datasets.imdbws.com/*'] }
];

const $ = (id) => document.getElementById(id);
const read = (keys) => new Promise(resolve => storage.get(keys, res => resolve(res || {})));
const write = (values) => new Promise(resolve => storage.set(values, () => resolve()));
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

$('version').textContent = `v${chrome.runtime.getManifest().version}`;

// Opened on a section (#access from a film page, #backup from the popup): it shows first
function showTarget() {
    const target = window.location.hash ? document.getElementById(window.location.hash.slice(1)) : null;
    document.querySelectorAll('.op-section').forEach(section => section.classList.toggle('is-target', section === target));
    if (target) target.scrollIntoView({ block: 'start' });
}
window.addEventListener('hashchange', showTarget);

/* --------------------------------------------------------------------------
   Sites
   -------------------------------------------------------------------------- */

let missing = [];

async function showSites() {
    const states = await Promise.all(SITES.map(site => chrome.permissions.contains({ origins: site.origins }).catch(() => true)));
    missing = SITES.filter((site, i) => !states[i]);
    $('sites').replaceChildren(...SITES.map((site, i) => {
        const row = el('li', 'op-site');
        row.append(
            el('span', 'op-site-name', site.name),
            el('span', 'op-site-why', site.why),
            el('span', `op-site-state ${states[i] ? 'is-ok' : 'is-missing'}`, states[i] ? '✓ Allowed' : 'Not allowed')
        );
        return row;
    }));
    const allow = $('allow');
    allow.hidden = !missing.length;
    allow.textContent = missing.length === 1 ? `Allow ${missing[0].name}` : 'Allow these sites';
    return missing.length === 0;
}

// Also allowed or taken back elsewhere (the browser's add-ons settings, the popup)
chrome.permissions.onAdded.addListener(() => showSites());
chrome.permissions.onRemoved.addListener(() => showSites());

// The browser asks from the click itself
$('allow').addEventListener('click', async () => {
    const result = $('access-result');
    result.classList.remove('is-error');
    let granted = false;
    try {
        granted = await chrome.permissions.request({ origins: missing.flatMap(site => site.origins) });
    } catch (err) {
        result.textContent = err.message;
        result.classList.add('is-error');
        return;
    }
    await showSites();
    if (granted) {
        result.textContent = 'Allowed. Back on Letterboxd, the page you came from loads its IMDb rating by itself.';
    } else {
        result.textContent = 'Not allowed: IMDb ratings and episodes stay off until you allow it.';
        result.classList.add('is-error');
    }
});

/* --------------------------------------------------------------------------
   Back up & restore. Restoring adds to what this browser has: switches and choices (IMDb data, best
   friends' order) are replaced, series keep their most recent progress, best friends and tags are put
   together.
   -------------------------------------------------------------------------- */

const BACKUP_KEYS = ['lbc_features', 'lbrnd_sound', 'lbc_imdb_level', 'lbc_bf_order', 'lbc_series_progress', 'lbc_best_friends', 'lbc_watchlist_tags'];
const BF_ORDERS = ['latest', 'mixed'];
const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 40;

const cleanText = (value, max) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const cleanTime = (value) => (Number.isFinite(value) && value > 0 ? Math.round(value) : 0);
const posInt = (value) => (Number.isInteger(value) && value > 0 ? value : 0);

// Avatars come from Letterboxd's own servers only
function cleanAvatar(value) {
    try {
        const url = new URL(String(value));
        return url.protocol === 'https:' && /(^|\.)(ltrbxd|letterboxd)\.com$/.test(url.hostname) ? url.href : '';
    } catch (e) {
        return '';
    }
}

function cleanTags(list) {
    const seen = new Set();
    const tags = [];
    for (const raw of Array.isArray(list) ? list : []) {
        const tag = cleanText(raw, MAX_TAG_LENGTH);
        if (!tag || seen.has(tag.toLowerCase())) continue;
        seen.add(tag.toLowerCase());
        tags.push(tag);
        if (tags.length === MAX_TAGS) break;
    }
    return tags;
}

// What a backup file holds, kept only in the shapes the extension writes
function cleanBackup(data) {
    const out = {};
    if (isObject(data.lbc_features)) {
        const features = {};
        Object.entries(data.lbc_features).forEach(([key, on]) => {
            if (/^[a-z]{2,20}$/.test(key) && typeof on === 'boolean') features[key] = on;
        });
        out.lbc_features = features;
    }
    if (typeof data.lbrnd_sound === 'boolean') out.lbrnd_sound = data.lbrnd_sound;
    if (LEVELS.includes(data.lbc_imdb_level)) out.lbc_imdb_level = data.lbc_imdb_level;
    if (BF_ORDERS.includes(data.lbc_bf_order)) out.lbc_bf_order = data.lbc_bf_order;

    if (isObject(data.lbc_series_progress)) {
        const series = {};
        Object.entries(data.lbc_series_progress).forEach(([id, raw]) => {
            if (!/^\d{1,10}$/.test(id) || !isObject(raw)) return;
            const entry = { w: [...new Set((Array.isArray(raw.w) ? raw.w : []).filter(n => posInt(n)))].slice(0, 20000), n: Number.isInteger(raw.n) && raw.n >= 0 ? raw.n : 0 };
            if (cleanTime(raw.at)) entry.at = cleanTime(raw.at);
            if (cleanText(raw.t, 300)) entry.t = cleanText(raw.t, 300);
            if (posInt(raw.c)) entry.c = raw.c;
            if (typeof raw.p === 'string' && /^\/film\/[^\/\s]+\/$/.test(raw.p)) entry.p = raw.p;
            if (entry.w.length || entry.n) series[id] = entry;
        });
        out.lbc_series_progress = series;
    }

    if (isObject(data.lbc_best_friends)) {
        const friends = {};
        Object.entries(data.lbc_best_friends).forEach(([username, raw]) => {
            if (!/^[a-z0-9_]{1,40}$/i.test(username) || !isObject(raw)) return;
            friends[username.toLowerCase()] = { n: cleanText(raw.n, 100) || username, a: cleanAvatar(raw.a), at: cleanTime(raw.at) || Date.now() };
        });
        out.lbc_best_friends = friends;
    }

    if (isObject(data.lbc_watchlist_tags)) {
        const films = {};
        Object.entries(data.lbc_watchlist_tags).forEach(([slug, raw]) => {
            if (!/^[a-z0-9][a-z0-9-]{0,150}$/.test(slug) || !isObject(raw)) return;
            const tags = cleanTags(raw.t);
            if (!tags.length) return;
            const entry = { t: tags, at: cleanTime(raw.at) || Date.now() };
            if (cleanText(raw.n, 300)) entry.n = cleanText(raw.n, 300);
            if (/^\d{4}$/.test(String(raw.y || ''))) entry.y = Number(raw.y);
            films[slug] = entry;
        });
        out.lbc_watchlist_tags = films;
    }
    return out;
}

function describe(data) {
    const parts = [];
    if (data.lbc_features || 'lbrnd_sound' in data || data.lbc_imdb_level || data.lbc_bf_order) parts.push('your switches');
    const count = (key) => (isObject(data[key]) ? Object.keys(data[key]).length : 0);
    if (count('lbc_series_progress')) parts.push(plural(count('lbc_series_progress'), 'series', 'series'));
    if (count('lbc_best_friends')) parts.push(plural(count('lbc_best_friends'), 'best friend'));
    if (count('lbc_watchlist_tags')) parts.push(plural(count('lbc_watchlist_tags'), 'tagged film'));
    return parts;
}

async function showExportSummary() {
    const parts = describe(await read(BACKUP_KEYS));
    $('export-summary').textContent = parts.length > 1 ? `With ${parts.join(', ')}.` : 'Only your switches so far.';
}

$('export').addEventListener('click', async () => {
    const data = await read(BACKUP_KEYS);
    const backup = { app: BACKUP_APP, version: chrome.runtime.getManifest().version, exportedAt: new Date().toISOString(), data };
    const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 1)], { type: 'application/json' }));
    const a = el('a');
    a.href = url;
    a.download = `letterboxd-companion-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    $('backup-result').classList.remove('is-error');
    $('backup-result').textContent = 'Backup downloaded.';
});

let pending = null;

function fail(message) {
    pending = null;
    $('import-preview').hidden = true;
    $('backup-result').textContent = message;
    $('backup-result').classList.add('is-error');
}

$('import-file').addEventListener('change', async (ev) => {
    const file = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    $('backup-result').textContent = '';
    $('backup-result').classList.remove('is-error');
    if (!file) return;
    if (file.size > 20 * 1048576) return fail('This file is too big to be a backup of Letterboxd Companion.');
    let backup;
    try {
        backup = JSON.parse(await file.text());
    } catch (e) {
        return fail('This file isn\'t a backup of Letterboxd Companion (not JSON).');
    }
    if (!isObject(backup) || backup.app !== BACKUP_APP || !isObject(backup.data)) {
        return fail('This file isn\'t a backup of Letterboxd Companion.');
    }
    const data = cleanBackup(backup.data);
    const parts = describe(data);
    if (!parts.length) return fail('This backup is empty.');
    pending = data;
    const when = Date.parse(backup.exportedAt);
    const from = Number.isFinite(when) ? ` from ${new Date(when).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}` : '';
    $('import-summary').textContent = `This backup${from} has ${parts.join(', ')}.`;
    $('import-preview').hidden = false;
});

$('import-cancel').addEventListener('click', () => {
    pending = null;
    $('import-preview').hidden = true;
});

$('import-apply').addEventListener('click', async () => {
    if (!pending) return;
    const data = pending;
    pending = null;
    const current = await read(BACKUP_KEYS);
    const next = {};
    if (data.lbc_features) next.lbc_features = { ...(isObject(current.lbc_features) ? current.lbc_features : {}), ...data.lbc_features };
    if ('lbrnd_sound' in data) next.lbrnd_sound = data.lbrnd_sound;
    if (data.lbc_imdb_level) next.lbc_imdb_level = data.lbc_imdb_level;
    if (data.lbc_bf_order) next.lbc_bf_order = data.lbc_bf_order;
    if (data.lbc_series_progress) {
        const series = isObject(current.lbc_series_progress) ? { ...current.lbc_series_progress } : {};
        Object.entries(data.lbc_series_progress).forEach(([id, entry]) => {
            const mine = series[id];
            if (!isObject(mine) || (entry.at || 0) >= (mine.at || 0)) series[id] = entry;
        });
        next.lbc_series_progress = series;
    }
    if (data.lbc_best_friends) {
        next.lbc_best_friends = { ...(isObject(current.lbc_best_friends) ? current.lbc_best_friends : {}), ...data.lbc_best_friends };
    }
    if (data.lbc_watchlist_tags) {
        const films = isObject(current.lbc_watchlist_tags) ? { ...current.lbc_watchlist_tags } : {};
        Object.entries(data.lbc_watchlist_tags).forEach(([slug, entry]) => {
            const mine = isObject(films[slug]) ? films[slug] : null;
            films[slug] = mine
                ? { ...mine, ...entry, t: cleanTags([...(mine.t || []), ...entry.t]), at: Math.max(mine.at || 0, entry.at || 0) }
                : entry;
        });
        next.lbc_watchlist_tags = films;
    }
    await write(next);
    $('import-preview').hidden = true;
    $('backup-result').classList.remove('is-error');
    $('backup-result').textContent = 'Restored. Letterboxd pages already open show it once reloaded.';
    showExportSummary();
});

showSites().then(showTarget);
showExportSummary();
