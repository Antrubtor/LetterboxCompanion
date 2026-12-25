/**
 * Letterboxd Companion: the Episodes block of a series (episodes by season with their IMDb rating and
 * name, progress ticked by hand, rewatches), shared by film pages (content script, loaded before
 * content.js) and the extension's series page. Episodes, names and ratings come from the background
 * script's local IMDb base. Information courtesy of IMDb (https://www.imdb.com). Used with permission.
 */
'use strict';

// eslint-disable-next-line no-var
var LBCEpisodes = (() => {
    const IMDB_CREDIT = 'Information courtesy of IMDb (https://www.imdb.com). Used with permission.';
    const SERIES_PROGRESS_KEY = 'lbc_series_progress'; // { [series IMDb number]: { w: [watched episode numbers], n: rewatches, at, t, c, p } }
    // Letterboxd page of IMDb titles: { ttID: { p: '/film/slug/' or null (no page), t: 'Title', at, v } }
    const PAGES_KEY = 'lbc_episode_pages';
    const PAGE_TTL_MS = 90 * 86400000; // titles hardly ever change
    const NO_PAGE_TTL_MS = 14 * 86400000; // checked again: Letterboxd keeps adding episodes
    // 2: an episode not linked to its IMDb ID is also searched by title; 3: only as "Series: Episode"
    const LOOKUP_VERSION = 3;
    const LOOKUP_GAP_MS = 700; // one title at a time, gently (Letterboxd's Cloudflare dislikes bursts)
    const PAGES_KEPT = 5000;
    const EPISODES_PAGE_SIZE = 50;
    const LETTERBOXD = 'https://letterboxd.com';

    const extStorage = (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) ? chrome.storage.local : null;
    const pause = (ms) => new Promise(r => setTimeout(r, ms));
    const EPISODES_CHECKED = 2; // a series' most voted episodes, checked by IMDb ID in searches
    const tconst = (id) => 'tt' + String(id).padStart(7, '0');
    const imdbUrl = (id) => `https://www.imdb.com/title/${tconst(id)}/`;

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = text;
        return node;
    }

    function formatVotes(n) {
        if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
        if (n >= 1e4) return `${Math.round(n / 1e3)}K`;
        if (n >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, '')}K`;
        return String(n);
    }

    // Case, accents and punctuation left out: "Love, Death & Robots" -> "love death and robots"
    function titleKey(text) {
        return (text || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
            .replace(/['’`]/g, '').replace(/&/g, ' and ')
            .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    }

    // "2019–" (still running), "2008–2013", "2019" (a single year, a miniseries)
    function seriesYears(series) {
        if (!series || !series.start) return '';
        if (!series.end) return `${series.start}–`;
        return series.end === series.start ? String(series.start) : `${series.start}–${series.end}`;
    }

    /* --------------------------------------------------------------------------
       Storage (extension storage, or the page's localStorage without it)
       -------------------------------------------------------------------------- */

    function storageGet(key) {
        return new Promise((resolve) => {
            if (!extStorage) {
                try { resolve(JSON.parse(localStorage.getItem(key) || 'null')); } catch (e) { resolve(null); }
                return;
            }
            try {
                extStorage.get(key, (res) => resolve(res ? res[key] : null));
            } catch (e) {
                resolve(null); // extension context invalidated (extension reloaded)
            }
        });
    }

    function storageSet(key, value) {
        return new Promise((resolve) => {
            if (!extStorage) {
                try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
                resolve();
                return;
            }
            try {
                extStorage.set({ [key]: value }, () => resolve());
            } catch (e) {
                resolve();
            }
        });
    }

    function watchStoredKey(key, onChange) {
        if (!extStorage) return;
        try {
            chrome.storage.onChanged.addListener((changes, area) => {
                if (area === 'local' && changes[key]) onChange(changes[key]);
            });
        } catch (e) {}
    }

    /* --------------------------------------------------------------------------
       Background script
       -------------------------------------------------------------------------- */

    function ask(message) {
        return new Promise((resolve, reject) => {
            try {
                chrome.runtime.sendMessage(message, (response) => {
                    const err = chrome.runtime.lastError;
                    if (err) return reject(new Error(err.message));
                    if (!response || !response.ok) {
                        // code: 'permission' (IMDb's site not allowed) or 'series-off' (series not kept)
                        return reject(Object.assign(new Error((response && response.error) || 'No answer from the extension'), { code: (response && response.code) || null }));
                    }
                    resolve(response);
                });
            } catch (e) {
                reject(e); // the extension was reloaded: this page's script is orphaned
            }
        });
    }

    // Long IMDb work (download, indexing): polls its progress, which also keeps the background worker awake
    function askWithProgress(message, onProgress) {
        let finished = false;
        const request = ask(message).finally(() => { finished = true; });
        (async () => {
            while (!finished) {
                await pause(700);
                if (finished) break;
                try {
                    const status = await ask({ type: 'imdb:status' });
                    if (!finished) onProgress(status.progress);
                } catch (e) {}
            }
        })();
        return request;
    }

    function describeProgress(p) {
        if (!p || p.phase === 'idle') return '';
        const pct = p.total ? ` ${Math.round((p.loaded / p.total) * 100)}%` : '';
        const size = p.total ? ` of ${Math.round(p.total / 1e6)} MB` : '';
        switch (p.phase) {
            case 'download-ratings': return `Downloading IMDb ratings…${pct}`;
            case 'download-titles': return `Downloading IMDb titles…${pct}${size}`;
            case 'download-episodes': return `Downloading IMDb episodes…${pct}${size}`;
            case 'build': return `Saving the series…${pct}`;
            default: return '';
        }
    }

    /* --------------------------------------------------------------------------
       Letterboxd page of an IMDb title, kept in PAGES_KEY. What other tabs store is taken in,
       and only the entries looked up here are written back (so a deletion in the popup sticks).
       -------------------------------------------------------------------------- */

    let pages = null;
    let pagesLoading = null;
    let pendingPages = {};
    let pagesSaveTimer = null;

    function loadPages() {
        if (pages) return Promise.resolve(pages);
        if (!pagesLoading) {
            pagesLoading = storageGet(PAGES_KEY).then((stored) => {
                pages = { ...(stored && typeof stored === 'object' ? stored : {}), ...pendingPages };
                return pages;
            }).finally(() => { pagesLoading = null; });
        }
        return pagesLoading;
    }

    watchStoredKey(PAGES_KEY, (change) => {
        if (pages) pages = { ...(change.newValue || {}), ...pendingPages };
    });

    // Known entry, or undefined when never looked up (or too old)
    function pageEntry(id) {
        const entry = pages && pages[tconst(id)];
        if (!entry || typeof entry !== 'object') return undefined;
        const version = entry.v || 1;
        if (entry.p === null && version < 2) return undefined; // not searched by title yet
        if (entry.found === 'title' && version < 3) return undefined; // matched by a looser rule: checked again
        const age = Date.now() - (entry.at || 0);
        return age > (entry.p ? PAGE_TTL_MS : NO_PAGE_TTL_MS) ? undefined : entry;
    }

    function rememberPage(id, entry) {
        const stamped = { ...entry, at: Date.now(), v: LOOKUP_VERSION };
        pendingPages[tconst(id)] = stamped;
        if (pages) pages[tconst(id)] = stamped;
        if (!pagesSaveTimer) pagesSaveTimer = setTimeout(savePages, 1500);
    }

    async function savePages() {
        clearTimeout(pagesSaveTimer);
        pagesSaveTimer = null;
        const pending = pendingPages;
        pendingPages = {};
        if (!Object.keys(pending).length) return;
        const stored = await storageGet(PAGES_KEY);
        const all = { ...(stored && typeof stored === 'object' ? stored : {}), ...pending };
        const keys = Object.keys(all);
        if (keys.length > PAGES_KEPT) {
            keys.sort((a, b) => (all[a].at || 0) - (all[b].at || 0))
                .slice(0, keys.length - PAGES_KEPT)
                .forEach(k => delete all[k]);
        }
        pages = { ...all, ...pendingPages };
        await storageSet(PAGES_KEY, all);
    }

    const credentialsFor = (origin) => (origin ? 'include' : 'same-origin');

    function checkAnswer(res) {
        if (res.status === 403 || res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
    }

    /**
     * Letterboxd redirects /imdb/<ID>/ to the film page when one is linked to that IMDb ID (and answers
     * "IMDb ID Not found" otherwise): a HEAD request gives the page without downloading it
     */
    async function pageLinkedTo(id, origin = '') {
        const res = await fetch(`${origin}/imdb/${tconst(id)}/`, { method: 'HEAD', credentials: credentialsFor(origin) });
        checkAnswer(res);
        const path = new URL(res.url).pathname;
        return res.redirected && /^\/film\/[^\/]+\/$/.test(path) ? path : null;
    }

    async function filmName(path, origin) {
        try {
            const res = await fetch(`${origin}${path}json/`, {
                credentials: credentialsFor(origin),
                headers: { 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
            });
            return res.ok ? ((await res.json()).name || '') : '';
        } catch (e) {
            return '';
        }
    }

    // Films found by Letterboxd's search (the results its search page loads): [{ p: '/film/slug/', t: name, y: year }]
    async function searchFilms(query, origin) {
        const res = await fetch(`${origin}/s/search/films/${encodeURIComponent(query)}/`, {
            credentials: credentialsFor(origin),
            headers: { 'X-Requested-With': 'XMLHttpRequest' }
        });
        checkAnswer(res);
        if (!res.ok) return [];
        const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
        return [...doc.querySelectorAll('li.search-result .film-title-wrapper > a[href^="/film/"]')].map((a) => {
            const year = a.closest('li.search-result').querySelector('small.metadata a');
            return {
                p: (a.getAttribute('href') || '').replace(/[?#].*$/, ''),
                t: [...a.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim(),
                y: year ? parseInt(year.textContent, 10) || null : null
            };
        }).filter(hit => /^\/film\/[^\/]+\/$/.test(hit.p));
    }

    const seriesKeysOf = (series) => [series.title, series.original].filter(Boolean).map(titleKey);

    // Letterboxd gives an episode its own year: within the series' years, give or take one
    const inSeriesYears = (hit, series) => !hit.y || !series.start
        || (hit.y >= series.start - 1 && hit.y <= (series.end || new Date().getFullYear()) + 1);

    // "Series: Episode" (or "Series - Episode"): one of the series' titles, then the name of one of its episodes
    function isEpisodeTitle(title, seriesKeys, names) {
        const separator = /\s*:\s*|\s+[-–—]\s+/g;
        for (let m = separator.exec(title); m; m = separator.exec(title)) {
            if (seriesKeys.includes(titleKey(title.slice(0, m.index)))
                && names.has(titleKey(title.slice(m.index + m[0].length)))) return true;
        }
        return false;
    }

    /**
     * For Letterboxd's search: whether Letterboxd has a series. Its own page (linked to its IMDb ID), or else
     * pages of its episodes: titled "Series: Episode" with the name of one of its episodes and a year in its
     * years, or linked to the IMDb ID of one of its most voted episodes. A film that only shares the series'
     * name (Carnival Row) or part of it (The Office Party) doesn't count.
     * known: an earlier answer about its own page. Gives { p: its page or null, e: an episode's page or null }
     */
    async function findSeriesPages(series, known, origin = '') {
        const p = known ? known.p : await pageLinkedTo(series.id, origin);
        if (p) return { p };
        const details = await ask({ type: 'imdb:series', id: series.id });
        const episodes = details.episodes || [];
        const names = new Set(episodes.map(ep => ep[5]).filter(Boolean).map(titleKey));
        if (names.size) {
            await pause(400);
            const seriesKeys = seriesKeysOf(details);
            const hit = (await searchFilms(details.title, origin)).find(hit =>
                inSeriesYears(hit, details) && isEpisodeTitle(hit.t, seriesKeys, names));
            if (hit) return { p: null, e: hit.p };
        }
        const mostVoted = episodes.filter(ep => ep[4] > 0).sort((a, b) => b[4] - a[4]).slice(0, EPISODES_CHECKED);
        for (const ep of mostVoted) {
            await pause(400);
            const path = await pageLinkedTo(ep[0], origin);
            if (path) return { p: null, e: path };
        }
        return { p: null, e: null };
    }

    /**
     * An episode's Letterboxd page: the one linked to its IMDb ID, or else (some pages only link to TMDB,
     * like Love, Death & Robots vol. 4) the film Letterboxd's search finds as "Series: Episode", from the
     * series' years. Not "The Office Pre-Pilot" for The Office's "Pilot", nor "The Office Party" for "Party".
     */
    async function lookUpEpisodePage(ep, series, origin = '') {
        const path = await pageLinkedTo(ep.id, origin);
        if (path) return { p: path, t: await filmName(path, origin) };
        if (!ep.name || !series || !series.title) return { p: null };
        await pause(400);
        const seriesKeys = seriesKeysOf(series);
        const name = new Set([titleKey(ep.name)]);
        const hit = (await searchFilms(`${series.title}: ${ep.name}`, origin)).find(hit =>
            inSeriesYears(hit, series) && isEpisodeTitle(hit.t, seriesKeys, name));
        return hit ? { p: hit.p, t: hit.t, found: 'title' } : { p: null };
    }

    /* --------------------------------------------------------------------------
       Episodes, seasons, progress
       -------------------------------------------------------------------------- */

    const seasonKeyOf = (season) => (season === null || season === 0 ? 'specials' : String(season));

    function seasonLabel(key) {
        if (key === 'specials') return 'Specials';
        return Number(key) > 1000 ? key : `S${key}`; // some shows number their seasons by year
    }

    function episodeCode(ep) {
        if (ep.season === null || ep.season === 0) return ep.number === null ? 'Special' : `Special ${ep.number}`;
        return ep.number === null ? `${seasonLabel(String(ep.season))}` : `${seasonLabel(String(ep.season))} E${ep.number}`;
    }

    // Without a name (IMDb's placeholder, or an unrated episode): "Episode 3"
    const defaultEpisodeLabel = (ep) => (ep.number === null ? 'Special' : `Episode ${ep.number}`);

    // First unwatched episode after the last one ticked (or the first unwatched overall)
    function nextEpisode(st) {
        let lastWatched = -1;
        st.episodes.forEach((ep, i) => { if (st.watched.has(ep.id)) lastWatched = i; });
        for (let i = lastWatched + 1; i < st.episodes.length; i++) {
            if (!st.watched.has(st.episodes[i].id)) return st.episodes[i];
        }
        return st.episodes.find(ep => !st.watched.has(ep.id)) || null;
    }

    function defaultSeason(st) {
        const current = st.current && st.episodes.find(ep => ep.id === st.current);
        if (current) return seasonKeyOf(current.season);
        const next = nextEpisode(st);
        return seasonKeyOf((next || st.episodes[0]).season);
    }

    let state = null; // the block on this page
    let progressWrites = 0; // this page's saves of the series progress in flight
    let progressSyncTimer = null;
    const lookupQueue = [];
    let lookupRunning = false;

    // Progress changed elsewhere (reset or deleted in the popup's Local data view, ticked in another tab):
    // the open block follows. This page's own saves leave the stored progress equal to the block's.
    watchStoredKey(SERIES_PROGRESS_KEY, () => {
        clearTimeout(progressSyncTimer);
        progressSyncTimer = setTimeout(syncProgress, 300);
    });

    /**
     * Adds the Episodes block to options.container:
     * - seriesId, or series: what imdb:series answered (the series page has it already)
     * - current: IMDb number of this page's episode; pagePath / pageTitle: this Letterboxd page
     * - origin: '' on letterboxd.com, LETTERBOXD elsewhere (links and lookups then go there)
     * - lookups: find the Letterboxd page of the episodes on screen as they show (otherwise on click)
     * - log: { isSignedIn(), logCurrent() } on film pages: a tick then opens the episode's log window
     * - compact: the series' name and IMDb link are already on the page
     */
    async function mount(options) {
        unmount();
        const opts = { origin: '', lookups: false, log: null, compact: false, ...options };
        const panel = el('section', 'lbc-episodes');
        panel.id = 'lbc-episodes';
        panel.appendChild(el('p', 'lbc-ep-loading', 'Finding the episodes…'));
        opts.container.appendChild(panel);
        const st = { panel, opts };
        state = st;

        try {
            const series = opts.series || await askWithProgress({ type: 'imdb:series', id: opts.seriesId }, (p) => {
                const loading = panel.querySelector('.lbc-ep-loading');
                if (loading) loading.textContent = describeProgress(p) || 'Finding the episodes…';
            });
            if (state !== st) return null;
            const episodes = (series.episodes || []).map(([id, season, number, rating, votes, name]) => ({ id, season, number, rating, votes, name: name || '' }));
            if (series.missing || !episodes.length) {
                panel.remove();
                state = null;
                return null;
            }
            const [progressStore] = await Promise.all([storageGet(SERIES_PROGRESS_KEY), loadPages()]);
            if (state !== st) return null;
            const saved = (progressStore && progressStore[series.id]) || {};
            const current = opts.current ? episodes.find(ep => ep.id === opts.current) : null;
            Object.assign(st, {
                series,
                parent: series.id,
                seriesName: series.title,
                current: current ? current.id : null,
                episodes,
                watched: new Set(saved.w || []),
                rewatches: saved.n || 0,
                season: null,
                showAll: false,
                confirmRewatch: false
            });
            // This page is the episode's page: no need to look it up
            if (current && opts.pagePath) rememberPage(current.id, { p: opts.pagePath, t: opts.pageTitle || '' });
            st.season = defaultSeason(st);
            render();
            if (opts.lookups) queueLookups();
            if (saved.w && (saved.t !== st.seriesName || saved.c !== episodes.length || (opts.pagePath && !saved.p))) saveProgress(false);
            return st;
        } catch (err) {
            if (state !== st) return null;
            panel.textContent = '';
            panel.appendChild(el('p', 'lbc-ep-loading', `Episodes unavailable (${err.message})`));
            return null;
        }
    }

    function unmount() {
        if (state) state.panel.remove();
        state = null;
        lookupQueue.length = 0;
    }

    /**
     * The series' entry: ticked episodes (w), rewatches (n), time of the last change (at), and for the
     * popup's Local data view the series' name (t), its number of episodes (c) and its Letterboxd page (p).
     * touch = false only fills in those details, keeping the time of the last change.
     */
    async function saveProgress(touch = true) {
        const st = state;
        if (!st || !st.episodes) return;
        progressWrites++;
        try {
            const store = (await storageGet(SERIES_PROGRESS_KEY)) || {};
            const old = store[st.parent];
            if (st.watched.size === 0 && !st.rewatches) {
                delete store[st.parent];
            } else {
                store[st.parent] = {
                    w: [...st.watched],
                    n: st.rewatches,
                    at: touch || !old || !old.at ? Date.now() : old.at,
                    t: st.seriesName,
                    c: st.episodes.length,
                    p: st.opts.pagePath || (old && old.p) || null
                };
            }
            await storageSet(SERIES_PROGRESS_KEY, store);
        } finally {
            progressWrites--;
        }
    }

    async function syncProgress() {
        const st = state;
        if (!st || !st.episodes || !st.panel.isConnected || progressWrites) return; // a save of ours is on its way: it calls back here
        const entry = ((await storageGet(SERIES_PROGRESS_KEY)) || {})[st.parent] || {};
        if (state !== st || progressWrites) return;
        const watched = Array.isArray(entry.w) ? entry.w : [];
        const rewatches = entry.n || 0;
        if (rewatches === st.rewatches && watched.length === st.watched.size && watched.every(id => st.watched.has(id))) return;
        st.watched = new Set(watched);
        st.rewatches = rewatches;
        st.confirmRewatch = false;
        render();
    }

    function toggleWatched(ep, upToHere) {
        const st = state;
        if (upToHere) {
            const idx = st.episodes.indexOf(ep);
            st.episodes.slice(0, idx + 1).forEach(e => st.watched.add(e.id));
        } else if (st.watched.has(ep.id)) {
            st.watched.delete(ep.id);
        } else {
            st.watched.add(ep.id);
        }
        st.confirmRewatch = false;
        render();
        saveProgress();
    }

    /**
     * Ticks an episode, then on film pages, when signed in and the episode has its own Letterboxd page,
     * opens that page's log window (/film/<slug>/review/: Letterboxd's own "Review or log…", or "Log again…"
     * with "I've watched this before" ticked once logged). Saving the log there stays the member's choice.
     */
    async function markWatched(ep) {
        const st = state;
        const wasNext = nextEpisode(st) === ep;
        st.watched.add(ep.id);
        st.confirmRewatch = false;
        if (wasNext) {
            const after = nextEpisode(st);
            if (after) st.season = seasonKeyOf(after.season); // the list follows along
        }
        render();
        await saveProgress();
        const log = st.opts.log;
        if (!log || !log.isSignedIn()) return;

        if (ep.id === st.current) {
            log.logCurrent();
            return;
        }
        let entry = pageEntry(ep.id);
        if (entry === undefined) {
            try {
                entry = await lookUpEpisodePage(ep, st.series, st.opts.origin);
                rememberPage(ep.id, entry);
                await savePages();
            } catch (err) {
                return; // Letterboxd unreachable: the tick is saved, nothing more to do
            }
        }
        if (entry && entry.p && state === st) window.location.href = `${st.opts.origin}${entry.p.replace(/\/?$/, '/')}review/`;
    }

    function markNextWatched() {
        const next = nextEpisode(state);
        if (next) markWatched(next);
    }

    // Clearing the ticks asks for a second click; the number of runs is kept
    function startRewatch() {
        const st = state;
        if (!st.confirmRewatch) {
            st.confirmRewatch = true;
            render();
            return;
        }
        st.watched.clear();
        st.rewatches++;
        st.confirmRewatch = false;
        st.season = defaultSeason(st);
        render();
        saveProgress();
    }

    /* --------------------------------------------------------------------------
       Letterboxd pages of the episodes on screen, looked up one at a time
       -------------------------------------------------------------------------- */

    /**
     * Queues the episodes not looked up yet, the season on screen first. A whole-series page rarely has
     * episode pages on Letterboxd: only the season on screen. An episode page: the whole series.
     */
    function queueLookups() {
        const st = state;
        if (!st || !st.opts.lookups) return;
        const onScreen = st.episodes.filter(ep => seasonKeyOf(ep.season) === st.season);
        const others = st.current ? st.episodes.filter(ep => seasonKeyOf(ep.season) !== st.season) : [];
        lookupQueue.length = 0;
        lookupQueue.push(...onScreen.concat(others).filter(ep => ep.id !== st.current && pageEntry(ep.id) === undefined));
        if (!lookupRunning && lookupQueue.length) runLookups();
        updateLookupStatus();
    }

    async function runLookups() {
        lookupRunning = true;
        let failures = 0;
        while (lookupQueue.length && state) {
            const st = state;
            const ep = lookupQueue.shift();
            if (pageEntry(ep.id) !== undefined) continue;
            try {
                rememberPage(ep.id, await lookUpEpisodePage(ep, st.series, st.opts.origin));
                failures = 0;
                refreshRow(ep);
            } catch (err) {
                // Refused or offline: wait longer each time, and give up for this visit after 3 tries
                if (++failures >= 3) break;
                lookupQueue.unshift(ep);
                await pause(3000 * failures);
                continue;
            }
            updateLookupStatus();
            await pause(LOOKUP_GAP_MS);
        }
        lookupRunning = false;
        updateLookupStatus();
    }

    function updateLookupStatus() {
        const st = state;
        if (st && st.panel) st.panel.classList.toggle('is-looking-up', lookupRunning); // the unchecked links' mark spins
        const status = st && st.episodes && st.panel.querySelector('.lbc-ep-lookup');
        if (!status) return;
        const pending = st.episodes.filter(ep => seasonKeyOf(ep.season) === st.season && ep.id !== st.current && pageEntry(ep.id) === undefined).length;
        status.hidden = !(lookupRunning && pending);
        status.textContent = `Looking for their Letterboxd pages… ${pending} left in this season`;
        // Lookups over (or given up): the rows still waiting show their plain label again
        if (!lookupRunning) {
            st.panel.querySelectorAll('.lbc-ep-name.is-pending').forEach(cell => {
                const ep = st.episodes.find(e => String(e.id) === cell.closest('.lbc-ep-row').dataset.ep);
                if (ep) fillName(cell, ep);
            });
        }
    }

    // Updates one row's title and the previous / next links once the episode's page is known
    function refreshRow(ep) {
        const st = state;
        if (!st || !st.panel.isConnected) return;
        const row = st.panel.querySelector(`.lbc-ep-row[data-ep="${ep.id}"]`);
        if (row) fillName(row.querySelector('.lbc-ep-name'), ep);
        const nextTitle = st.panel.querySelector(`.lbc-ep-next-title[data-ep="${ep.id}"]`);
        if (nextTitle) {
            nextTitle.textContent = nameOf(ep);
            nextTitle.title = nextTitle.textContent;
        }
        const nav = st.panel.querySelector('.lbc-ep-nav');
        if (nav) nav.replaceWith(buildNav());
    }

    // "Black Mirror: San Junipero" -> "San Junipero"
    function episodeTitleFrom(name, seriesName) {
        if (!name) return '';
        const prefix = `${seriesName || ''}: `;
        if (seriesName && name.toLowerCase().startsWith(prefix.toLowerCase())) return name.slice(prefix.length);
        const colon = name.indexOf(': ');
        return colon > 0 ? name.slice(colon + 2) : name;
    }

    // IMDb's name, else the title of its Letterboxd page
    function nameOf(ep) {
        if (ep.name) return ep.name;
        const entry = pageEntry(ep.id);
        return entry && entry.p ? episodeTitleFrom(entry.t, state.seriesName) : '';
    }

    /**
     * Where an episode opens: its Letterboxd page, or IMDb (new tab) when Letterboxd has none for it.
     * Not looked up yet: looked up on click. The extension's page of a series only on IMDb doesn't look
     * them up: IMDb straight away (unless a Letterboxd page is already known).
     */
    function createEpisodeAnchor(ep, label, className) {
        const origin = state.opts.origin;
        const entry = pageEntry(ep.id);
        const a = el('a', className, label);
        if (entry && entry.p) {
            a.href = `${origin}${entry.p}`;
            a.title = `${episodeCode(ep)} on Letterboxd`;
        } else if ((entry && entry.p === null) || !state.opts.lookups) {
            a.href = imdbUrl(ep.id);
            a.target = '_blank';
            a.rel = 'noopener';
            a.classList.add('is-imdb');
            a.title = entry
                ? `${episodeCode(ep)} has no Letterboxd page (none linked to its IMDb ID, none found by its title): opens it on IMDb`
                : `${episodeCode(ep)} on IMDb`;
        } else {
            // Not looked up yet: IMDb until a Letterboxd page is confirmed (a click still looks it up).
            // Its own mark (↻), neither IMDb's (↗) nor Letterboxd's (none)
            a.href = imdbUrl(ep.id);
            a.target = '_blank';
            a.rel = 'noopener';
            a.classList.add('is-unchecked');
            a.title = `${episodeCode(ep)}: opens its Letterboxd page if it has one, otherwise IMDb`;
            a.addEventListener('click', (ev) => {
                if (ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
                ev.preventDefault();
                openEpisode(ep, a);
            });
        }
        return a;
    }

    // Letterboxd in this tab, IMDb in a new one
    async function openEpisode(ep, anchor) {
        const st = state;
        anchor.classList.add('is-busy');
        let entry = null;
        try {
            entry = await lookUpEpisodePage(ep, st.series, st.opts.origin);
            rememberPage(ep.id, entry);
            await savePages();
        } catch (err) {
            // the lookup failed: IMDb
        }
        if (entry && entry.p) {
            window.location.href = `${st.opts.origin}${entry.p}`;
            return;
        }
        openImdb(ep.id);
        anchor.classList.remove('is-busy');
        if (entry && state === st) refreshRow(ep); // a plain IMDb link from now on
    }

    // After a lookup the click no longer lets the page open a tab itself (blocked as a pop-up): the background opens it
    function openImdb(id) {
        ask({ type: 'open:imdb', id }).catch(() => window.open(imdbUrl(id), '_blank', 'noopener'));
    }

    // The title cell: a link to the episode (this page's own episode is plain text)
    function fillName(cell, ep) {
        const st = state;
        cell.textContent = '';
        cell.classList.remove('is-pending');
        if (ep.id === st.current) {
            const name = nameOf(ep) || st.opts.currentName || '';
            cell.append(name || defaultEpisodeLabel(ep));
            cell.appendChild(el('span', 'lbc-ep-here', 'this page'));
            cell.title = name;
            return;
        }
        const pending = !ep.name && pageEntry(ep.id) === undefined && lookupRunning;
        const label = nameOf(ep) || (pending ? '…' : defaultEpisodeLabel(ep));
        if (pending) cell.classList.add('is-pending');
        cell.appendChild(createEpisodeAnchor(ep, label, 'lbc-ep-title-link'));
        cell.title = pending ? '' : label;
    }

    // On an episode page: previous / next episodes
    function buildNav() {
        const st = state;
        const nav = el('nav', 'lbc-ep-nav');
        const currentIndex = st.episodes.findIndex(ep => ep.id === st.current);
        const prevEp = st.episodes[currentIndex - 1];
        const nextEp = st.episodes[currentIndex + 1];
        // Unnumbered specials all read "Special": say previous / next instead
        const navText = (ep, fallback) => {
            const code = ep.number === null ? fallback : episodeCode(ep);
            const title = nameOf(ep);
            return title ? `${code} · ${title}` : code;
        };
        nav.appendChild(prevEp ? createEpisodeAnchor(prevEp, `‹ ${navText(prevEp, 'Previous')}`, 'lbc-ep-navlink') : el('span', '', ''));
        nav.appendChild(nextEp ? createEpisodeAnchor(nextEp, `${navText(nextEp, 'Next')} ›`, 'lbc-ep-navlink') : el('span', '', ''));
        return nav;
    }

    function render() {
        const st = state;
        if (!st || !st.episodes || !st.panel.isConnected) return;
        const { panel, episodes, opts } = st;
        const total = episodes.length;
        const watchedCount = episodes.filter(ep => st.watched.has(ep.id)).length;
        const currentIndex = st.current ? episodes.findIndex(ep => ep.id === st.current) : -1;
        const current = currentIndex >= 0 ? episodes[currentIndex] : null;
        const next = nextEpisode(st);
        const seasonKeys = [...new Set(episodes.map(ep => seasonKeyOf(ep.season)))];
        const numberedSeasons = seasonKeys.filter(k => k !== 'specials').length;
        const logs = !!opts.log;

        panel.textContent = '';

        // Header: series, where this page sits, link to the series on IMDb
        const header = el('header', 'lbc-ep-header');
        const titleBox = el('div', 'lbc-ep-titlebox');
        titleBox.appendChild(el('span', 'lbc-ep-kicker', opts.compact ? 'Your progress' : 'Episodes'));
        titleBox.appendChild(el('h2', 'lbc-ep-title', opts.compact ? 'Episodes' : st.seriesName));
        let sub;
        if (current && (current.season === null || current.season === 0) && current.number === null) {
            sub = `IMDb doesn't number this episode · one of ${total} in its series`;
        } else if (current) {
            sub = `${episodeCode(current)} · episode ${currentIndex + 1} of ${total}`;
        } else {
            sub = `${numberedSeasons} season${numberedSeasons === 1 ? '' : 's'} · ${total} episode${total === 1 ? '' : 's'}`;
        }
        titleBox.appendChild(el('p', 'lbc-ep-sub', sub));
        header.appendChild(titleBox);
        if (!opts.compact) {
            const seriesLink = el('a', 'lbc-ep-imdb-series', 'Series on IMDb ↗');
            seriesLink.href = imdbUrl(st.parent);
            seriesLink.target = '_blank';
            seriesLink.rel = 'noopener';
            if (st.current) seriesLink.title = 'IMDb sometimes files an episode under a broader programme: this is the series IMDb gives';
            header.appendChild(seriesLink);
        }
        panel.appendChild(header);

        // Progress
        const progressBox = el('div', 'lbc-ep-progress');
        const bar = el('div', 'lbc-ep-bar');
        const fill = el('div', 'lbc-ep-bar-fill');
        fill.style.width = `${total ? (watchedCount / total) * 100 : 0}%`;
        bar.appendChild(fill);
        const progressText = el('div', 'lbc-ep-progress-text');
        progressText.appendChild(el('span', '', `${watchedCount} / ${total} watched${st.rewatches ? ` · rewatch ${st.rewatches}` : ''}`));
        // Rewatch: a small action next to the progress (clearing the ticks asks for a second click)
        if (watchedCount > 0) {
            const rewatch = el('button', 'lbc-ep-textbtn' + (st.confirmRewatch ? ' is-confirm' : ''),
                st.confirmRewatch ? `Click again to clear ${watchedCount} tick${watchedCount === 1 ? '' : 's'}` : 'Start a rewatch');
            rewatch.type = 'button';
            rewatch.addEventListener('click', startRewatch);
            progressText.appendChild(rewatch);
        }
        progressBox.append(bar, progressText);
        panel.appendChild(progressBox);

        // Season tabs
        if (seasonKeys.length > 1) {
            const tabs = el('div', 'lbc-ep-seasons');
            seasonKeys.forEach(key => {
                const inSeason = episodes.filter(ep => seasonKeyOf(ep.season) === key);
                const done = inSeason.filter(ep => st.watched.has(ep.id)).length;
                const tab = el('button', 'lbc-ep-season' + (key === st.season ? ' is-active' : '') + (done === inSeason.length ? ' is-done' : ''));
                tab.type = 'button';
                tab.append(seasonLabel(key), el('span', 'lbc-ep-season-count', `${done}/${inSeason.length}`));
                tab.addEventListener('click', () => {
                    st.season = key;
                    st.showAll = false;
                    render();
                    queueLookups(); // this season's pages first
                });
                tabs.appendChild(tab);
            });
            panel.appendChild(tabs);
        }

        // Episodes of the selected season
        const lookupStatus = el('p', 'lbc-ep-lookup');
        lookupStatus.hidden = true;
        panel.appendChild(lookupStatus);

        const inSeason = episodes.filter(ep => seasonKeyOf(ep.season) === st.season);
        const shown = st.showAll ? inSeason : inSeason.slice(0, EPISODES_PAGE_SIZE);
        const list = el('ol', 'lbc-ep-list');
        shown.forEach(ep => {
            const watched = st.watched.has(ep.id);
            const isCurrent = ep.id === st.current;
            const row = el('li', 'lbc-ep-row' + (watched ? ' is-watched' : '') + (isCurrent ? ' is-current' : '') + (next && ep.id === next.id ? ' is-next' : ''));
            row.dataset.ep = ep.id;

            const check = el('button', 'lbc-ep-check', watched ? '✓' : '');
            check.type = 'button';
            check.setAttribute('aria-pressed', String(watched));
            check.title = watched
                ? 'Watched: click to untick'
                : logs
                    ? 'Mark as watched, then log it on its Letterboxd page if it has one (shift-click: tick everything up to here, without logging)'
                    : 'Mark as watched (shift-click: tick everything up to here)';
            check.addEventListener('click', (ev) => {
                if (ev.shiftKey) toggleWatched(ep, true);
                else if (st.watched.has(ep.id)) toggleWatched(ep, false);
                else markWatched(ep);
            });

            const code = el('span', 'lbc-ep-code', ep.season === null || ep.season === 0 ? (ep.number === null ? '–' : `#${ep.number}`) : (ep.number === null ? '–' : `E${ep.number}`));
            const name = el('span', 'lbc-ep-name');
            fillName(name, ep);
            // The rating opens the episode on IMDb (the only IMDb link left on narrow screens)
            const rating = el('a', 'lbc-ep-rating', typeof ep.rating === 'number' ? `★ ${ep.rating.toFixed(1)}` : '–');
            rating.href = imdbUrl(ep.id);
            rating.target = '_blank';
            rating.rel = 'noopener';
            rating.title = typeof ep.rating === 'number' ? `IMDb ${ep.rating.toFixed(1)}/10 · ${ep.votes.toLocaleString('en-US')} votes` : 'No IMDb rating yet';
            row.append(check, code, name, rating);
            list.appendChild(row);
        });
        panel.appendChild(list);
        updateLookupStatus();

        if (inSeason.length > shown.length) {
            const more = el('button', 'lbc-ep-more', `Show all ${inSeason.length} episodes`);
            more.type = 'button';
            more.addEventListener('click', () => {
                st.showAll = true;
                render();
            });
            panel.appendChild(more);
        }

        // Next up: one line whatever the title's length (a long title is cut with "…"), the button beside it
        const actions = el('div', 'lbc-ep-actions');
        const nextBox = el('div', 'lbc-ep-next');
        nextBox.appendChild(el('span', 'lbc-ep-next-label', next ? 'Next up' : 'All done'));
        const nextLine = el('span', 'lbc-ep-next-line');
        if (next) {
            nextLine.appendChild(el('strong', 'lbc-ep-next-code', episodeCode(next)));
            const nextTitle = el('span', 'lbc-ep-next-title', nameOf(next));
            nextTitle.dataset.ep = next.id;
            nextTitle.title = nextTitle.textContent;
            nextLine.appendChild(nextTitle);
            if (typeof next.rating === 'number') nextLine.appendChild(el('span', 'lbc-ep-next-rating', `★ ${next.rating.toFixed(1)}`));
        } else {
            nextLine.appendChild(el('span', 'lbc-ep-next-title', 'Every episode watched'));
        }
        nextBox.appendChild(nextLine);
        actions.appendChild(nextBox);
        if (next) {
            const mark = el('button', 'lbc-ep-btn', 'Mark as watched');
            mark.type = 'button';
            mark.title = logs ? 'Ticks it here, then opens its Letterboxd log window if it has a page' : 'Ticks it here';
            mark.addEventListener('click', markNextWatched);
            actions.appendChild(mark);
        }
        panel.appendChild(actions);

        // On an episode page: previous / next episode pages
        if (current) panel.appendChild(buildNav());

        panel.appendChild(el('p', 'lbc-ep-source',
            `Episodes, names and ratings: IMDb public data. ${IMDB_CREDIT} Progress is saved on this browser only.`));
    }

    return {
        IMDB_CREDIT, LETTERBOXD, tconst, imdbUrl, formatVotes, titleKey, seriesYears, findSeriesPages,
        ask, askWithProgress, describeProgress,
        loadPages, pageEntry, rememberPage, savePages, pageLinkedTo,
        mount, unmount
    };
})();
