/**
 * Letterboxd Companion: background script (Chrome service worker / Firefox event page)
 *
 * IMDb's public datasets (personal, non-commercial use: https://developer.imdb.com/non-commercial-datasets/)
 * are downloaded by each browser for itself and read as they arrive: the files themselves are never kept.
 * What is kept, in IndexedDB, is one merged base:
 * - the rating and vote count of every rated title: an uncompressed table, read for every film page
 * - rated episode -> its series: a table for episode pages
 * - one compressed block per rated series (adult titles left out): its title, original title, years,
 *   genres, its episodes (ID, season, number; past 500 episodes, only the rated ones) and the names of
 *   its rated episodes
 * - the titles of those series in one compressed block, for searching
 * title.ratings is read again every week, title.basics and title.episode every month. The previous base
 * keeps answering until the new one is complete.
 * Information courtesy of IMDb (https://www.imdb.com). Used with permission.
 */
'use strict';

const IMDB_DATASETS = 'https://datasets.imdbws.com/';
const RATINGS_FILE = 'title.ratings.tsv.gz';
const BASICS_FILE = 'title.basics.tsv.gz';
const EPISODES_FILE = 'title.episode.tsv.gz';
const RATINGS_MAX_AGE_MS = 7 * 86400000;
const SERIES_MAX_AGE_MS = 30 * 86400000;
const RETRY_AFTER_MS = 6 * 3600000; // an update in the background that didn't finish waits this long
const DATA_VERSION = 2;
const EPISODE_CAP = 500; // longer series (talk shows, dailies…) keep only their rated episodes
const BLOCK_BATCH = 2000; // series blocks written per IndexedDB transaction
const NO_SEASON = 0xFFFF; // "\N" in the files
const NO_NUMBER = 0xFFFFFFFF;
// IMDb's placeholder names ("Episode #1.3"), which say nothing the season and number don't
const GENERIC_NAME = /^Episode #?\d+(\.\d+)?$/;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/* --------------------------------------------------------------------------
   IndexedDB: "kv" holds the tables, "blocks" one compressed block per series
   -------------------------------------------------------------------------- */

let dbPromise = null;

function openDb() {
    if (!dbPromise) {
        dbPromise = new Promise((resolve, reject) => {
            const req = indexedDB.open('lbc-imdb', 2);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
                if (!db.objectStoreNames.contains('blocks')) db.createObjectStore('blocks');
            };
            req.onsuccess = () => {
                const db = req.result;
                db.onversionchange = () => {
                    db.close();
                    dbPromise = null;
                };
                resolve(db);
            };
            req.onerror = () => {
                dbPromise = null;
                reject(req.error);
            };
        });
    }
    return dbPromise;
}

// Runs operation(store) in one transaction; resolves with its request's result once committed
function dbRun(storeName, mode, operation) {
    return openDb().then(db => new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const req = operation(tx.objectStore(storeName));
        tx.oncomplete = () => resolve(req ? req.result : undefined);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    }));
}

const dbGet = (key) => dbRun('kv', 'readonly', store => store.get(key));
const dbPut = (key, value) => dbRun('kv', 'readwrite', store => { store.put(value, key); return null; });
const dbClearAll = () => Promise.all(['kv', 'blocks'].map(name => dbRun(name, 'readwrite', store => { store.clear(); return null; })));

// Blocks are keyed by generation and series: a new base is written beside the one in use
const GEN_SPAN = 2 ** 32;
const blockKey = (gen, id) => gen * GEN_SPAN + id;

function deleteBlocksExcept(gen) {
    return dbRun('blocks', 'readwrite', store => {
        if (gen > 0) store.delete(IDBKeyRange.upperBound(gen * GEN_SPAN, true));
        store.delete(IDBKeyRange.lowerBound((gen + 1) * GEN_SPAN));
        return null;
    });
}

const putBlocks = (entries) => dbRun('blocks', 'readwrite', store => {
    entries.forEach(([key, value]) => store.put(value, key));
    return null;
});

// What version 1.7 kept: an index and the raw episode file
const OLD_KEYS = ['index', 'indexInfo', 'episodesAt', 'episodesParts', 'episodesBytes'];
const OLD_PREFIXES = ['episodesPart:', 'series:'];

const deleteOldFormat = () => dbRun('kv', 'readwrite', store => {
    OLD_KEYS.forEach(key => store.delete(key));
    OLD_PREFIXES.forEach(prefix => store.delete(IDBKeyRange.bound(prefix, prefix + '￿')));
    return null;
});

/* --------------------------------------------------------------------------
   Parsing helpers (tab-separated files, one title per line, sorted by ID as text)
   -------------------------------------------------------------------------- */

const tconst = (id) => 'tt' + String(id).padStart(7, '0');

function digitsAt(text, from, to) {
    let n = 0;
    for (let i = from; i < to; i++) n = n * 10 + (text.charCodeAt(i) - 48);
    return n;
}

function indexOfSorted(array, value) {
    let lo = 0;
    let hi = array.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const v = array[mid];
        if (v === value) return mid;
        if (v < value) lo = mid + 1;
        else hi = mid - 1;
    }
    return -1;
}

function grow(array, size) {
    const bigger = new array.constructor(size);
    bigger.set(array);
    return bigger;
}

// A typed array filled one value at a time
class Column {
    constructor(Type, size) {
        this.a = new Type(size);
        this.n = 0;
    }
    push(value) {
        if (this.n === this.a.length) this.a = grow(this.a, Math.ceil(this.a.length * 1.5));
        this.a[this.n++] = value;
    }
}

// Texts kept as UTF-8 bytes: a substring of the decoded file would keep its whole chunk in memory
class TextColumn {
    constructor(size) {
        this.bytes = new Uint8Array(size);
        this.used = 0;
        this.ends = new Column(Uint32Array, 1 << 16);
    }
    push(text) {
        const room = text.length * 3;
        if (this.bytes.length - this.used < room) {
            let size = this.bytes.length * 2;
            while (size - this.used < room) size *= 2;
            this.bytes = grow(this.bytes, size);
        }
        this.used += encoder.encodeInto(text, this.bytes.subarray(this.used)).written;
        this.ends.push(this.used);
    }
    get(i) {
        const ends = this.ends.a;
        return decoder.decode(this.bytes.subarray(i ? ends[i - 1] : 0, ends[i]));
    }
}

// Order that sorts ids[0..n) by number (the files are sorted as text: tt10000000 before tt1000001)
const ORDER_SPAN = 2 ** 23;

function sortedOrder(ids, n) {
    const order = new Uint32Array(n);
    if (n >= ORDER_SPAN) {
        for (let i = 0; i < n; i++) order[i] = i;
        return order.sort((a, b) => ids[a] - ids[b]);
    }
    // id * 2^23 + index stays an exact double: one native numeric sort
    const keys = new Float64Array(n);
    for (let i = 0; i < n; i++) keys[i] = ids[i] * ORDER_SPAN + i;
    keys.sort();
    for (let i = 0; i < n; i++) order[i] = keys[i] % ORDER_SPAN;
    return order;
}

function permute(array, order) {
    const out = new array.constructor(order.length);
    for (let i = 0; i < order.length; i++) out[i] = array[order[i]];
    return out;
}

// Current long task, polled by the pages that wait for it (which also keeps this worker awake)
let progress = { phase: 'idle', loaded: 0, total: 0 };

function counted(stream, phase, total) {
    progress = { phase, loaded: 0, total };
    return stream.pipeThrough(new TransformStream({
        transform(chunk, controller) {
            progress.loaded += chunk.byteLength;
            controller.enqueue(chunk);
        }
    }));
}

async function download(file, phase, signal) {
    const res = await fetch(IMDB_DATASETS + file, { cache: 'no-store', signal });
    if (!res.ok || !res.body) throw new Error(`IMDb ${file}: HTTP ${res.status}`);
    return counted(res.body, phase, Number(res.headers.get('content-length')) || 0);
}

/**
 * Calls onLine(text, start, end) for each line of a gzipped TSV stream, header skipped
 */
async function forEachLine(gzipStream, onLine) {
    const reader = gzipStream.pipeThrough(new DecompressionStream('gzip')).pipeThrough(new TextDecoderStream()).getReader();
    let rest = '';
    let header = true;
    for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const text = rest + value;
        let start = 0;
        let nl;
        while ((nl = text.indexOf('\n', start)) !== -1) {
            if (header) header = false;
            else if (nl > start) onLine(text, start, nl);
            start = nl + 1;
        }
        rest = text.slice(start);
    }
    if (rest && !header) onLine(rest, 0, rest.length);
}

/* --------------------------------------------------------------------------
   Compression: one deflate stream per block (a writer: far cheaper per call than a Response)
   -------------------------------------------------------------------------- */

async function readAll(readable) {
    const reader = readable.getReader();
    const parts = [];
    let size = 0;
    for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        parts.push(value);
        size += value.byteLength;
    }
    // A view over a bigger buffer would store the whole buffer
    if (parts.length === 1 && parts[0].byteOffset === 0 && parts[0].byteLength === parts[0].buffer.byteLength) return parts[0];
    const out = new Uint8Array(size);
    let at = 0;
    for (const part of parts) {
        out.set(part, at);
        at += part.byteLength;
    }
    return out;
}

function through(transform, bytes) {
    const writer = transform.writable.getWriter();
    writer.write(bytes).catch(() => {});
    writer.close().catch(() => {}); // an error surfaces on the readable side
    return readAll(transform.readable);
}

const compress = (bytes) => through(new CompressionStream('deflate-raw'), bytes);
const inflate = async (bytes) => decoder.decode(await through(new DecompressionStream('deflate-raw'), bytes));

/* --------------------------------------------------------------------------
   Reading the three files
   -------------------------------------------------------------------------- */

// title.ratings -> IDs (sorted), rating x10, vote counts
async function readRatings(signal) {
    const ids = new Column(Int32Array, 1 << 21);
    const values = new Column(Uint8Array, 1 << 21);
    const votes = new Column(Uint32Array, 1 << 21);
    await forEachLine(await download(RATINGS_FILE, 'download-ratings', signal), (t, s, e) => {
        const t1 = t.indexOf('\t', s);
        const t2 = t.indexOf('\t', t1 + 1);
        if (t1 < 0 || t2 < 0 || t2 > e) return;
        const dot = t.indexOf('.', t1 + 1);
        ids.push(digitsAt(t, s + 2, t1));
        values.push(dot > 0 && dot < t2 ? digitsAt(t, t1 + 1, dot) * 10 + digitsAt(t, dot + 1, dot + 2) : digitsAt(t, t1 + 1, t2) * 10);
        votes.push(digitsAt(t, t2 + 1, e));
    });
    const order = sortedOrder(ids.a, ids.n);
    return { ids: permute(ids.a, order), values: permute(values.a, order), votes: permute(votes.a, order) };
}

/**
 * title.basics -> rated series that aren't adult titles ("title \t original or '' \t start \t end \t genres"),
 * and the names of rated episodes (placeholders left out)
 */
async function readTitles(ratingIds, signal) {
    const seriesIds = new Column(Int32Array, 1 << 18);
    const seriesInfo = new TextColumn(1 << 23);
    const nameIds = new Column(Int32Array, 1 << 20);
    const names = new TextColumn(1 << 24);
    await forEachLine(await download(BASICS_FILE, 'download-titles', signal), (t, s, e) => {
        const t1 = t.indexOf('\t', s);
        if (t1 < 0 || t.charCodeAt(t1 + 1) !== 116 || t.charCodeAt(t1 + 2) !== 118) return; // not "tv…"
        let series;
        if (t.startsWith('tvEpisode\t', t1 + 1)) series = false;
        else if (t.startsWith('tvSeries\t', t1 + 1) || t.startsWith('tvMiniSeries\t', t1 + 1)) series = true;
        else return;
        const id = digitsAt(t, s + 2, t1);
        if (indexOfSorted(ratingIds, id) < 0) return;
        const t2 = t.indexOf('\t', t1 + 1);
        const t3 = t.indexOf('\t', t2 + 1);
        const t4 = t.indexOf('\t', t3 + 1);
        if (t4 < 0 || t4 > e) return;
        const title = t.slice(t2 + 1, t3);
        if (!series) {
            if (!GENERIC_NAME.test(title)) {
                nameIds.push(id);
                names.push(title);
            }
            return;
        }
        if (t.charCodeAt(t4 + 1) !== 48) return; // isAdult
        const t5 = t.indexOf('\t', t4 + 1);
        const t6 = t.indexOf('\t', t5 + 1);
        const t7 = t.indexOf('\t', t6 + 1);
        const t8 = t.indexOf('\t', t7 + 1);
        if (t8 < 0 || t8 > e) return;
        const field = (from, to) => (t.charCodeAt(from) === 92 ? '' : t.slice(from, to)); // "\N": none
        const original = t.slice(t3 + 1, t4);
        seriesIds.push(id);
        seriesInfo.push(`${title}\t${original === title ? '' : original}\t${field(t5 + 1, t6)}\t${field(t6 + 1, t7)}\t${field(t8 + 1, e)}`);
    });
    const seriesOrder = sortedOrder(seriesIds.a, seriesIds.n);
    const nameOrder = sortedOrder(nameIds.a, nameIds.n);
    return {
        seriesIds: permute(seriesIds.a, seriesOrder), seriesOrder, seriesInfo,
        nameIds: permute(nameIds.a, nameOrder), nameOrder, names
    };
}

/**
 * title.episode -> the episodes of those series, grouped by series (starts[p]..starts[p + 1]),
 * and rated episode -> series sorted by episode
 */
async function readEpisodes(seriesIds, ratingIds, signal) {
    const total = new Uint32Array(seriesIds.length); // every episode of the series, kept or not
    const ep = new Column(Int32Array, 6000000);
    const owner = new Column(Uint32Array, 6000000); // the series' index
    const season = new Column(Uint16Array, 6000000);
    const number = new Column(Uint32Array, 6000000);
    const rated = new Column(Uint8Array, 6000000);
    await forEachLine(await download(EPISODES_FILE, 'download-episodes', signal), (t, s, e) => {
        const t1 = t.indexOf('\t', s);
        const t2 = t.indexOf('\t', t1 + 1);
        const t3 = t.indexOf('\t', t2 + 1);
        if (t1 < 0 || t2 < 0 || t3 < 0 || t3 > e) return;
        const p = indexOfSorted(seriesIds, digitsAt(t, t1 + 3, t2));
        if (p < 0) return;
        const id = digitsAt(t, s + 2, t1);
        const isRated = indexOfSorted(ratingIds, id) >= 0;
        if (++total[p] > EPISODE_CAP && !isRated) return; // past the cap only rated episodes are kept
        ep.push(id);
        owner.push(p);
        season.push(t.charCodeAt(t2 + 1) === 92 ? NO_SEASON : Math.min(digitsAt(t, t2 + 1, t3), NO_SEASON - 1));
        number.push(t.charCodeAt(t3 + 1) === 92 ? NO_NUMBER : digitsAt(t, t3 + 1, e));
        rated.push(isRated ? 1 : 0);
    });

    // A series past the cap also drops the unrated episodes read before it got there
    const keep = (i) => rated.a[i] === 1 || total[owner.a[i]] <= EPISODE_CAP;
    const starts = new Uint32Array(seriesIds.length + 1);
    let ratedCount = 0;
    for (let i = 0; i < ep.n; i++) {
        if (keep(i)) starts[owner.a[i] + 1]++;
        if (rated.a[i]) ratedCount++;
    }
    for (let p = 0; p < seriesIds.length; p++) starts[p + 1] += starts[p];
    const kept = starts[seriesIds.length];
    const ids = new Int32Array(kept);
    const seasons = new Uint16Array(kept);
    const numbers = new Uint32Array(kept);
    const fill = starts.slice(0, seriesIds.length);
    const mapEpisodes = new Int32Array(ratedCount);
    const mapSeries = new Int32Array(ratedCount);
    let m = 0;
    for (let i = 0; i < ep.n; i++) {
        if (rated.a[i]) {
            mapEpisodes[m] = ep.a[i];
            mapSeries[m++] = seriesIds[owner.a[i]];
        }
        if (!keep(i)) continue;
        const j = fill[owner.a[i]]++;
        ids[j] = ep.a[i];
        seasons[j] = season.a[i];
        numbers[j] = number.a[i];
    }
    const order = sortedOrder(mapEpisodes, ratedCount);
    return { starts, ids, seasons, numbers, episodeIds: permute(mapEpisodes, order), episodeSeries: permute(mapSeries, order) };
}

/* --------------------------------------------------------------------------
   Writing the base
   Block of a series: "title \t original \t start \t end \t genres", then one line per episode in
   viewing order: "ID minus the previous one (base 36) \t season \t number [\t name]"
   -------------------------------------------------------------------------- */

// Numbered seasons first, then specials (season 0 or none); unnumbered episodes last in their season
const seasonRank = (s) => (s === 0 || s === NO_SEASON ? 0x10000 : s);

async function writeBlocks(gen, titles, eps, stillWanted) {
    const { seriesIds } = titles;
    const n = seriesIds.length;
    progress = { phase: 'build', loaded: 0, total: n };
    const sizes = { blocks: 0, episodes: eps.ids.length, names: 0 };
    let batch = [];
    const order = [];
    for (let p = 0; p < n; p++) {
        order.length = 0;
        for (let i = eps.starts[p]; i < eps.starts[p + 1]; i++) order.push(i);
        order.sort((a, b) => (seasonRank(eps.seasons[a]) - seasonRank(eps.seasons[b]))
            || (eps.numbers[a] - eps.numbers[b]) || (eps.ids[a] - eps.ids[b]));
        let text = titles.seriesInfo.get(titles.seriesOrder[p]);
        let prev = seriesIds[p];
        for (const i of order) {
            const id = eps.ids[i];
            const s = eps.seasons[i];
            const num = eps.numbers[i];
            const k = indexOfSorted(titles.nameIds, id);
            const name = k >= 0 ? titles.names.get(titles.nameOrder[k]) : '';
            if (name) sizes.names++;
            text += `\n${(id - prev).toString(36)}\t${s === NO_SEASON ? '' : s}\t${num === NO_NUMBER ? '' : num}${name ? '\t' + name : ''}`;
            prev = id;
        }
        const block = await compress(encoder.encode(text));
        sizes.blocks += block.byteLength;
        batch.push([blockKey(gen, seriesIds[p]), block]);
        if (batch.length === BLOCK_BATCH || p === n - 1) {
            stillWanted();
            await putBlocks(batch);
            batch = [];
            progress.loaded = p + 1;
        }
    }
    return sizes;
}

// Search block: "ID minus the previous one (base 36) \t title \t original \t start \t end" per series
function titlesText(titles) {
    const lines = [];
    let prev = 0;
    titles.seriesIds.forEach((id, p) => {
        const info = titles.seriesInfo.get(titles.seriesOrder[p]);
        lines.push(`${(id - prev).toString(36)}\t${info.slice(0, info.lastIndexOf('\t'))}`);
        prev = id;
    });
    return lines.join('\n');
}

/* --------------------------------------------------------------------------
   Data lifecycle: loaded from IndexedDB, built on first use, refreshed when stale
   -------------------------------------------------------------------------- */

let ratings = null; // { at, ids, values, votes }
let index = null; // { at, gen, seriesIds, episodeIds, episodeSeries, sizes }
let legacyIndex = null; // version 1.7's index: whether a title is a series or an episode, until the new base is ready
let titles = null; // the search block, decoded once per worker life
let loading = null;
let loaded = false;
let build = null; // { full, ratingsReady, done, abort }
let tryAt = null; // start of the last build, kept in IndexedDB
let generation = 0; // bumped when the data is deleted: a build under way then stores nothing

function loadStored() {
    if (loaded) return Promise.resolve();
    if (!loading) {
        loading = (async () => {
            const [storedRatings, storedIndex] = await Promise.all([dbGet('ratingsTable'), dbGet('seriesIndex')]);
            if (storedRatings && storedRatings.version === DATA_VERSION) ratings = storedRatings;
            if (storedIndex && storedIndex.version === DATA_VERSION) index = storedIndex;
            if (!index) {
                // Version 1.7's base answers until the new one is ready
                const old = await dbGet('index');
                if (old && old.version === 1) {
                    if (!ratings) ratings = { at: old.ratingsAt, ids: old.ratingIds, values: old.ratingValues, votes: old.ratingVotes, legacy: true };
                    legacyIndex = { parents: old.parents, epIds: old.epIds, epParents: old.epParents };
                }
            }
            loaded = true;
        })().finally(() => { loading = null; });
    }
    return loading;
}

// Long downloads: an extension API call now and then keeps Chrome's worker and Firefox's event page
// from being stopped as idle (after 30 s without one)
function keepAwake() {
    const timer = setInterval(() => {
        try { chrome.runtime.getPlatformInfo(() => void chrome.runtime.lastError); } catch (e) {}
    }, 20000);
    return () => clearInterval(timer);
}

/**
 * Downloads and reads the files. full = false: ratings only (the weekly update).
 * ratingsReady resolves as soon as the ratings are usable, done once everything is stored.
 */
function startBuild(full) {
    if (build) return build;
    const gen = generation;
    const abort = new AbortController();
    const stillWanted = () => {
        if (gen !== generation) throw new Error('IMDb data deleted');
    };
    let ratingsDone;
    const ratingsReady = new Promise((resolve, reject) => { ratingsDone = { resolve, reject }; });
    ratingsReady.catch(() => {}); // reported through done
    const stopKeepingAwake = keepAwake();

    const done = (async () => {
        try {
            const now = Date.now();
            tryAt = now;
            await dbPut('tryAt', now);
            const table = { version: DATA_VERSION, at: now, ...(await readRatings(abort.signal)) };
            stillWanted();
            await dbPut('ratingsTable', table);
            stillWanted();
            ratings = table;
            ratingsDone.resolve();
            if (!full) return;

            const titleData = await readTitles(table.ids, abort.signal);
            stillWanted();
            const eps = await readEpisodes(titleData.seriesIds, table.ids, abort.signal);
            stillWanted();
            const inUse = index ? index.gen : 0;
            const nextGen = inUse + 1;
            await deleteBlocksExcept(inUse); // left by a build that didn't finish
            const sizes = await writeBlocks(nextGen, titleData, eps, stillWanted);
            const searchBlock = await compress(encoder.encode(titlesText(titleData)));
            sizes.titles = searchBlock.byteLength;
            sizes.series = titleData.seriesIds.length;
            stillWanted();
            const next = {
                version: DATA_VERSION, at: now, gen: nextGen, sizes,
                seriesIds: titleData.seriesIds, episodeIds: eps.episodeIds, episodeSeries: eps.episodeSeries
            };
            await dbRun('kv', 'readwrite', store => {
                store.put(next, 'seriesIndex');
                store.put({ gen: nextGen, bytes: searchBlock }, 'seriesTitles');
                return null;
            });
            index = next;
            titles = null;
            legacyIndex = null;
            // The previous base goes once the new one is in place
            await deleteBlocksExcept(nextGen);
            await deleteOldFormat();
        } catch (err) {
            ratingsDone.reject(err);
            if (gen !== generation) await dbClearAll().catch(() => {}); // deleted meanwhile: nothing stays
            throw err;
        } finally {
            stopKeepingAwake();
            build = null;
            progress = { phase: 'idle', loaded: 0, total: 0 };
        }
    })();
    build = { full, ratingsReady, done, abort };
    return build;
}

// Updates in the background: series once a month, ratings once a week (a failed try waits a few hours)
async function scheduleRefresh() {
    if (build) return;
    const now = Date.now();
    const seriesStale = !index || now - index.at > SERIES_MAX_AGE_MS;
    const ratingsStale = !ratings || now - ratings.at > RATINGS_MAX_AGE_MS;
    if (!seriesStale && !ratingsStale) return;
    if (tryAt === null) tryAt = (await dbGet('tryAt').catch(() => 0)) || 0;
    if (build || now - tryAt < RETRY_AFTER_MS) return;
    startBuild(seriesStale).done.catch(() => {});
}

async function ensureRatings() {
    await loadStored();
    if (!ratings) await startBuild(true).ratingsReady;
    scheduleRefresh().catch(() => {});
    return ratings;
}

async function ensureIndex() {
    await loadStored();
    while (!index) {
        const running = startBuild(true);
        await running.done;
        if (!index && running.full) throw new Error('IMDb series data unavailable');
    }
    scheduleRefresh().catch(() => {});
    return index;
}

function ratingOf(id) {
    const i = ratings ? indexOfSorted(ratings.ids, id) : -1;
    return i >= 0 ? { rating: ratings.values[i] / 10, votes: ratings.votes[i] } : { rating: null, votes: 0 };
}

/**
 * A film page's title: rating, and whether it is a series or an episode (with its series).
 * Before the series are indexed (first download), kind is null and indexing true; wait = true waits for them.
 */
async function titleInfo(id, wait) {
    await ensureRatings();
    if (!index && wait) await ensureIndex();
    const info = { id, kind: 'title', updatedAt: ratings.at, ...ratingOf(id) };
    const seriesIds = index ? index.seriesIds : legacyIndex && legacyIndex.parents;
    const episodeIds = index ? index.episodeIds : legacyIndex && legacyIndex.epIds;
    const episodeSeries = index ? index.episodeSeries : legacyIndex && legacyIndex.epParents;
    if (!seriesIds) {
        info.kind = null;
        info.indexing = true;
        return info;
    }
    if (indexOfSorted(seriesIds, id) >= 0) {
        info.kind = 'series';
    } else {
        const i = indexOfSorted(episodeIds, id);
        if (i >= 0) {
            info.kind = 'episode';
            info.parent = episodeSeries[i];
            info.parentRating = ratingOf(info.parent);
        }
    }
    if (!index) info.indexing = true; // answered by version 1.7's index
    return info;
}

/**
 * A series and its episodes: [id, season, number, rating, votes, name] in viewing order
 */
async function seriesDetails(id) {
    const idx = await ensureIndex();
    const block = indexOfSorted(idx.seriesIds, id) >= 0
        ? await dbRun('blocks', 'readonly', store => store.get(blockKey(idx.gen, id)))
        : null;
    if (!block) return { id, missing: true };
    const lines = (await inflate(block)).split('\n');
    const [title, original, start, end, genres] = lines[0].split('\t');
    const episodes = [];
    let prev = id;
    for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        const t1 = line.indexOf('\t');
        const t2 = line.indexOf('\t', t1 + 1);
        const t3 = line.indexOf('\t', t2 + 1);
        const ep = prev + parseInt(line.slice(0, t1), 36);
        prev = ep;
        const season = line.slice(t1 + 1, t2);
        const number = t3 < 0 ? line.slice(t2 + 1) : line.slice(t2 + 1, t3);
        const { rating, votes } = ratingOf(ep);
        episodes.push([ep, season === '' ? null : Number(season), number === '' ? null : Number(number), rating, votes, t3 < 0 ? '' : line.slice(t3 + 1)]);
    }
    return {
        id, title, original: original || null,
        start: start ? Number(start) : null, end: end ? Number(end) : null,
        genres: genres ? genres.split(',') : [],
        ...ratingOf(id),
        episodes, updatedAt: ratings ? ratings.at : idx.at, seriesAt: idx.at
    };
}

/* --------------------------------------------------------------------------
   Search in the series' titles and original titles (case and accents ignored), ranked by votes
   -------------------------------------------------------------------------- */

function searchKey(text) {
    return (text || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
        .replace(/['’`]/g, '').replace(/&/g, ' and ')
        .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

async function loadTitles(idx) {
    if (titles && titles.gen === idx.gen) return titles;
    const stored = await dbGet('seriesTitles');
    if (!stored || stored.gen !== idx.gen) throw new Error('IMDb series titles missing');
    const lines = (await inflate(stored.bytes)).split('\n');
    const loadedTitles = { gen: idx.gen, ids: new Int32Array(lines.length), title: [], original: [], start: [], end: [], keys: [] };
    let prev = 0;
    lines.forEach((line, i) => {
        const [delta, title, original, start, end] = line.split('\t');
        prev += parseInt(delta, 36);
        loadedTitles.ids[i] = prev;
        loadedTitles.title.push(title);
        loadedTitles.original.push(original || null);
        loadedTitles.start.push(start ? Number(start) : null);
        loadedTitles.end.push(end ? Number(end) : null);
        // " title words | original words ": " word" finds words starting with it in either
        loadedTitles.keys.push(` ${searchKey(title)} | ${searchKey(original)} `);
    });
    titles = loadedTitles;
    return titles;
}

async function searchSeries(query, limit) {
    const idx = await ensureIndex();
    const t = await loadTitles(idx);
    const wanted = searchKey(query);
    const words = wanted.split(' ').filter(Boolean);
    if (!words.length) return [];
    const found = [];
    for (let i = 0; i < t.keys.length; i++) {
        const key = t.keys[i];
        if (!words.every(w => key.includes(' ' + w))) continue;
        // The whole title first, then titles starting with the query, then the rest; by votes in each
        const bar = key.indexOf(' | ');
        const titleKey = key.slice(1, bar);
        const originalKey = key.slice(bar + 3, -1);
        const rank = titleKey === wanted || originalKey === wanted ? 0
            : titleKey.startsWith(wanted + ' ') || originalKey.startsWith(wanted + ' ') ? 1 : 2;
        found.push({ i, rank, votes: ratingOf(t.ids[i]).votes });
    }
    found.sort((a, b) => (a.rank - b.rank) || (b.votes - a.votes));
    return found.slice(0, limit).map(({ i }) => ({
        id: t.ids[i], title: t.title[i], original: t.original[i], start: t.start[i], end: t.end[i], ...ratingOf(t.ids[i])
    }));
}

/* --------------------------------------------------------------------------
   Space taken, for the popup's Local data view
   -------------------------------------------------------------------------- */

// Rough size of a stored value: what its Blobs and typed arrays hold, about 8 bytes per number
function sizeOf(value) {
    if (value instanceof Blob) return value.size;
    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return value.byteLength;
    if (typeof value === 'string') return value.length;
    if (value && typeof value === 'object') return Object.values(value).reduce((n, v) => n + sizeOf(v), 0);
    return 8;
}

async function dataUsage() {
    await loadStored();
    const keys = (await dbRun('kv', 'readonly', store => store.getAllKeys())).map(String);
    const ratingsInfo = ratings && !ratings.legacy
        ? { bytes: ratings.ids.byteLength + ratings.values.byteLength + ratings.votes.byteLength, at: ratings.at, count: ratings.ids.length }
        : null;
    const seriesInfo = index ? {
        at: index.at,
        count: index.sizes.series,
        episodes: index.sizes.episodes,
        blocksBytes: index.sizes.blocks,
        tableBytes: index.seriesIds.byteLength + index.episodeIds.byteLength + index.episodeSeries.byteLength,
        rated: index.episodeIds.length,
        titlesBytes: index.sizes.titles
    } : null;
    // Version 1.7's files, until the new base replaces them
    let legacy = null;
    if (keys.some(k => OLD_KEYS.includes(k) || OLD_PREFIXES.some(prefix => k.startsWith(prefix)))) {
        let bytes = 0;
        const indexInfo = await dbGet('indexInfo');
        if (indexInfo) bytes += indexInfo.bytes;
        else if (keys.includes('index')) bytes += sizeOf(await dbGet('index'));
        if (keys.some(k => k.startsWith('episodesPart:'))) bytes += (await dbGet('episodesBytes')) || 0;
        for (const key of keys.filter(k => k.startsWith('series:'))) bytes += sizeOf(await dbGet(key));
        legacy = { bytes };
    }
    return {
        bytes: (ratingsInfo ? ratingsInfo.bytes : 0)
            + (seriesInfo ? seriesInfo.blocksBytes + seriesInfo.tableBytes + seriesInfo.titlesBytes : 0)
            + (legacy ? legacy.bytes : 0),
        ratings: ratingsInfo,
        series: seriesInfo,
        legacy,
        building: !!build,
        buildingFull: !!(build && build.full)
    };
}

/* --------------------------------------------------------------------------
   Messages from the content script, the popup and the series page
   -------------------------------------------------------------------------- */

function checkId(value) {
    const id = Number(String(value).replace(/^tt/, ''));
    if (!Number.isInteger(id) || id <= 0) throw new Error('Bad IMDb ID');
    return id;
}

const handlers = {
    'imdb:status': async () => {
        await loadStored().catch(() => {});
        return { progress, ready: !!index, ratingsAt: ratings ? ratings.at : null, seriesAt: index ? index.at : null, building: !!build };
    },
    'imdb:title': (msg) => titleInfo(checkId(msg.id), !!msg.wait),
    'imdb:series': (msg) => seriesDetails(checkId(msg.id)),
    'imdb:search': async (msg) => ({
        results: await searchSeries(String(msg.query || '').slice(0, 200), Math.min(Math.max(Number(msg.limit) || 20, 1), 100))
    }),
    'imdb:refresh': () => startBuild(true).done.then(() => ({ ratingsAt: ratings.at, seriesAt: index.at })),
    'imdb:usage': () => dataUsage(),
    // An episode's IMDb page in a new tab beside the asking one (after a lookup, a page can't open one itself)
    'open:imdb': async (msg, sender) => {
        const tab = sender && sender.tab;
        await chrome.tabs.create({
            url: `https://www.imdb.com/title/${tconst(checkId(msg.id))}/`,
            ...(tab ? { windowId: tab.windowId, index: tab.index + 1, openerTabId: tab.id } : {})
        });
        return {};
    },
    'imdb:clear': async () => {
        generation++;
        if (build) build.abort.abort();
        ratings = null;
        index = null;
        legacyIndex = null;
        titles = null;
        loaded = false;
        tryAt = null;
        await dbClearAll();
        return { cleared: true };
    }
};

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
        const handler = msg && typeof msg.type === 'string' ? handlers[msg.type] : null;
        if (!handler || (sender && sender.id && sender.id !== chrome.runtime.id)) return false;
        Promise.resolve()
            .then(() => handler(msg, sender))
            .then(
                (result) => sendResponse({ ok: true, ...result }),
                (err) => sendResponse({ ok: false, error: String((err && err.message) || err) })
            );
        return true; // answered asynchronously
    });
}
