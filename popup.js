// Popup Script
document.addEventListener('DOMContentLoaded', () => {
    const toggleSound = document.getElementById('toggle-sound');
    const bfOrderInputs = document.querySelectorAll('input[name="bf-order"]');
    const featureToggles = document.querySelectorAll('.feature-toggle');

    const tiles = document.querySelectorAll('.page-tile');

    // Tiles of switched-off features stay clickable but are dimmed, and so is the best friends' order without Best friends
    const dimTiles = (features) => {
        tiles.forEach(tile => tile.classList.toggle('is-off', features[tile.dataset.feature] === false));
        bfOrderInputs.forEach(input => { input.disabled = features.friends === false; });
        document.getElementById('bf-order-row').classList.toggle('is-off', features.friends === false);
    };

    /* ----------------------------------------------------------------------
       What each setting does: the ⓘ next to its name shows it on hover, click or keyboard focus (and
       the name itself after a moment, like a tooltip). A click elsewhere or Escape hides it.
       ---------------------------------------------------------------------- */

    const tip = document.getElementById('tip');
    let tipOwner = null; // the ⓘ whose text is shown
    let tipPinned = false; // opened by a click: stays until a click elsewhere or Escape
    let tipTimer = 0;

    function showTip(button) {
        clearTimeout(tipTimer);
        if (tipOwner && tipOwner !== button) tipOwner.removeAttribute('aria-describedby');
        tipOwner = button;
        button.setAttribute('aria-describedby', 'tip');
        tip.textContent = button.dataset.tip;
        tip.style.left = '0px'; // measured at full width, then placed
        tip.style.top = '0px';
        tip.hidden = false;
        // Under the ⓘ, or over it when there's no room below, always inside the popup
        const box = button.getBoundingClientRect();
        const width = tip.offsetWidth;
        const height = tip.offsetHeight;
        const centre = box.left + box.width / 2;
        const left = Math.round(Math.max(8, Math.min(centre - width / 2, document.documentElement.clientWidth - width - 8)));
        const below = box.bottom + 8 + height <= window.innerHeight - 4 || box.top - 8 - height < 4;
        tip.classList.toggle('is-above', !below);
        tip.style.left = `${left}px`;
        tip.style.top = `${Math.round(below ? box.bottom + 8 : box.top - 8 - height)}px`;
        tip.style.setProperty('--arrow-x', `${Math.round(Math.max(10, Math.min(centre - left, width - 10)))}px`);
    }

    function hideTip() {
        clearTimeout(tipTimer);
        tipPinned = false;
        if (!tipOwner) return;
        tipOwner.removeAttribute('aria-describedby');
        tipOwner = null;
        tip.hidden = true;
    }

    // A text that changes while it shows (IMDb data) is shown again
    const refreshTip = (button) => {
        if (tipOwner === button) showTip(button);
    };

    const tipLater = (action, delay) => {
        clearTimeout(tipTimer);
        tipTimer = setTimeout(action, delay);
    };

    // The ⓘ under the pointer, or the one next to the name under it
    function tipButtonAt(target) {
        if (!target) return null;
        const button = target.closest('.tip-btn');
        if (button) return button;
        const next = target.closest('.setting-label')?.nextElementSibling;
        return next && next.classList.contains('tip-btn') ? next : null;
    }

    const elementOf = (event) => (event.target instanceof Element ? event.target : null);

    document.addEventListener('pointerover', (event) => {
        if (tipPinned) return;
        const target = elementOf(event);
        if (target && target.closest('#tip')) return clearTimeout(tipTimer); // its text can be hovered
        const button = tipButtonAt(target);
        if (button && button === tipOwner) clearTimeout(tipTimer);
        else if (button) tipLater(() => showTip(button), tipOwner || target.closest('.tip-btn') ? 50 : 500);
        else if (tipOwner) tipLater(hideTip, 150);
        else clearTimeout(tipTimer);
    });

    document.documentElement.addEventListener('pointerleave', () => {
        if (!tipPinned) tipLater(hideTip, 150);
    });

    document.addEventListener('click', (event) => {
        const target = elementOf(event);
        const button = target && target.closest('.tip-btn');
        if (button && tipPinned && tipOwner === button) hideTip();
        else if (button) {
            showTip(button);
            tipPinned = true;
        } else if (tipPinned && !(target && target.closest('#tip'))) hideTip();
    });

    // From the keyboard, shown while the ⓘ has the focus
    document.addEventListener('focusin', (event) => {
        const button = elementOf(event)?.closest('.tip-btn');
        if (button && button.matches(':focus-visible')) showTip(button);
    });

    document.addEventListener('focusout', (event) => {
        if (event.target === tipOwner) hideTip();
    });

    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && tipOwner) {
            event.preventDefault();
            hideTip();
        }
    });

    // Preferences live in extension storage so content scripts on letterboxd.com can read them
    const loadMainView = () => {
        chrome.storage.local.get(['lbrnd_sound', 'lbc_features', 'lbc_username', 'lbc_bf_order', LEVEL_KEY], (res) => {
            toggleSound.checked = res.lbrnd_sound !== false;
            const order = res.lbc_bf_order === 'mixed' ? 'mixed' : 'latest'; // newest first unless mixed
            bfOrderInputs.forEach(input => { input.checked = input.value === order; });

            // Every feature is on unless switched off here
            const features = res.lbc_features || {};
            featureToggles.forEach(input => {
                input.checked = features[input.dataset.feature] !== false;
            });
            dimTiles(features);
            levelSelect.value = LEVEL_INFO[res[LEVEL_KEY]] ? res[LEVEL_KEY] : 'default';
            showLevel();
            checkAccess();

            // Shortcuts to the signed-in member's pages (username saved by the content script)
            const username = typeof res.lbc_username === 'string' && /^[a-z0-9_-]+$/i.test(res.lbc_username) ? res.lbc_username : null;
            tiles.forEach(tile => {
                tile.href = username ? `https://letterboxd.com/${username}/${tile.dataset.path}` : 'https://letterboxd.com/';
            });
            document.getElementById('tiles-note').hidden = !!username;
        });
        showUpdateBanner();
    };

    toggleSound.addEventListener('change', () => {
        chrome.storage.local.set({ lbrnd_sound: toggleSound.checked });
    });

    bfOrderInputs.forEach(input => {
        input.addEventListener('change', () => {
            if (input.checked) chrome.storage.local.set({ lbc_bf_order: input.value });
        });
    });

    featureToggles.forEach(input => {
        input.addEventListener('change', () => {
            const features = {};
            featureToggles.forEach(t => {
                features[t.dataset.feature] = t.checked;
            });
            chrome.storage.local.set({ lbc_features: features });
            dimTiles(features);
            // Switching IMDb off also frees the space its data takes (downloaded again if switched back on)
            if (input.dataset.feature === 'imdb' && !input.checked) {
                askBackground({ type: 'imdb:clear' }).then(refreshData);
            }
            if (input.dataset.feature === 'imdb') {
                showLevel();
                checkAccess();
            }
        });
    });

    /* ----------------------------------------------------------------------
       IMDb data: what to keep. Ratings only deletes the rest at once; any other choice downloads the
       files again and replaces the base (background.js, applyLevel). Sizes measured in December 2026.
       ---------------------------------------------------------------------- */

    const LEVEL_KEY = 'lbc_imdb_level';
    // Rated series: the ones IMDb has a rating for (142,000 in December 2026); all series: 382,000
    const LEVEL_INFO = {
        ratings: { download: 'about 9 MB from IMDb once a week', keeps: 'IMDb\'s ratings only, for film pages: no Episodes block, no series only on IMDb' },
        series: { download: 'about 300 MB from IMDb once a month', keeps: 'the ratings, and the series IMDb has a rating for, with their episodes by season and their ratings, but no episode titles' },
        default: { download: 'about 300 MB from IMDb once a month', keeps: 'the ratings, and the series IMDb has a rating for, with their episodes and the titles of the rated ones (what the extension kept so far)' },
        allSeries: { download: 'about 300 MB from IMDb once a month', keeps: 'the ratings, and every IMDb series, rated or not, with its episodes and the titles of the rated ones' },
        full: { download: 'about 300 MB from IMDb once a month', keeps: 'the ratings, and the series IMDb has a rating for, with every episode and its title, the longest series included' },
        everything: { download: 'about 300 MB from IMDb once a month', keeps: 'the ratings, and every IMDb series, rated or not, with every episode and its title: the longest update, and the most memory while it runs' }
    };
    const levelSelect = document.getElementById('imdb-level');
    const levelNote = document.getElementById('imdb-level-note');
    const levelTip = document.getElementById('imdb-level-tip');
    let levelWatch = null;
    let levelBusy = false;

    const imdbSwitchedOn = () => {
        const input = document.querySelector('.feature-toggle[data-feature="imdb"]');
        return !input || input.checked;
    };

    function describeProgress(p) {
        if (!p || p.phase === 'idle') return 'Updating IMDb data…';
        const pct = p.total ? ` ${Math.round((p.loaded / p.total) * 100)}%` : '';
        switch (p.phase) {
            case 'download-ratings': return `Downloading IMDb ratings…${pct}`;
            case 'download-titles': return `Downloading IMDb titles…${pct}`;
            case 'download-episodes': return `Downloading IMDb episodes…${pct}`;
            case 'build': return `Saving the series…${pct}`;
            default: return 'Updating IMDb data…';
        }
    }

    function showLevel() {
        const on = imdbSwitchedOn();
        const info = LEVEL_INFO[levelSelect.value];
        levelSelect.disabled = !on;
        levelTip.dataset.tip = on ? `What IMDb data to keep on this computer. This choice keeps ${info.keeps}. It downloads ${info.download}.`
            : 'What IMDb data to keep on this computer. IMDb & episodes is switched off: nothing is kept.';
        refreshTip(levelTip);
        if (!levelBusy) levelNote.textContent = on ? `Downloads ${info.download}` : 'Switched off: nothing kept';
        watchLevel();
    }

    // While the background downloads, its progress replaces the note (the popup asks every second)
    async function watchLevel() {
        clearTimeout(levelWatch);
        const status = imdbSwitchedOn() ? await askBackground({ type: 'imdb:status' }) : null;
        levelBusy = !!(status && status.building);
        levelNote.classList.toggle('is-busy', levelBusy);
        if (levelBusy) {
            levelNote.textContent = describeProgress(status.progress);
            levelWatch = setTimeout(watchLevel, 1000);
        } else if (imdbSwitchedOn()) {
            levelNote.textContent = `Downloads ${LEVEL_INFO[levelSelect.value].download}`;
        }
    }

    levelSelect.addEventListener('change', () => {
        chrome.storage.local.set({ [LEVEL_KEY]: levelSelect.value }, () => {
            showLevel();
            setTimeout(watchLevel, 600); // the background starts on the change
            if (!dataView.hidden) refreshData();
        });
    });

    /* ----------------------------------------------------------------------
       Sites the browser lets the extension use: Firefox doesn't ask for a site an update adds (IMDb's
       files in 1.8), and both browsers let people withdraw one
       ---------------------------------------------------------------------- */

    const IMDB_ORIGINS = ['https://datasets.imdbws.com/*'];
    const LETTERBOXD_ORIGINS = ['*://letterboxd.com/*', '*://*.letterboxd.com/*'];
    const accessBanner = document.getElementById('access-banner');
    let missingOrigins = [];

    const allowed = (origins) => chrome.permissions.contains({ origins }).catch(() => true);

    async function checkAccess() {
        const [letterboxd, imdb] = await Promise.all([allowed(LETTERBOXD_ORIGINS), allowed(IMDB_ORIGINS)]);
        missingOrigins = [...(letterboxd ? [] : LETTERBOXD_ORIGINS), ...(imdb || !imdbSwitchedOn() ? [] : IMDB_ORIGINS)];
        accessBanner.hidden = !missingOrigins.length;
        if (!letterboxd) {
            document.getElementById('access-banner-title').textContent = 'Letterboxd Companion needs your OK';
            document.getElementById('access-banner-text').textContent = imdb
                ? 'Your browser doesn\'t let it run on letterboxd.com.'
                : 'Your browser doesn\'t let it run on letterboxd.com or read IMDb\'s files.';
        }
    }

    chrome.permissions.onAdded.addListener(() => checkAccess());
    chrome.permissions.onRemoved.addListener(() => checkAccess());

    // Asked from the click itself (Firefox closes the popup while it asks: the banner goes once allowed)
    accessBanner.addEventListener('click', () => {
        chrome.permissions.request({ origins: missingOrigins })
            .then((granted) => { if (granted) checkAccess(); })
            .catch(() => openOptions('access'));
    });

    function openOptions(section) {
        chrome.tabs.create({ url: chrome.runtime.getURL(`options.html${section ? `#${section}` : ''}`) });
        window.close();
    }
    document.getElementById('data-backup').addEventListener('click', () => openOptions('backup'));

    // Installed version, and the newer release found by the content script (see checkForUpdate)
    const current = chrome.runtime.getManifest().version;
    document.getElementById('popup-version').textContent = `v${current}`;

    const isNewer = (a, b) => {
        const pa = String(a).split('.').map(n => parseInt(n, 10) || 0);
        const pb = String(b).split('.').map(n => parseInt(n, 10) || 0);
        for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
            if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
        }
        return false;
    };

    function showUpdateBanner() {
        chrome.storage.local.get('lbc_update', (res) => {
            const update = res && res.lbc_update;
            const banner = document.getElementById('update-banner');
            banner.hidden = true;
            if (!update || !update.latest || !isNewer(update.latest, current)) return;
            document.getElementById('update-banner-title').textContent = `Version ${update.latest} available`;
            if (typeof update.url === 'string' && update.url.startsWith('https://github.com/Antrubtor/LetterboxCompanion/')) {
                banner.href = update.url;
            }
            banner.hidden = false;
        });
    }

    /* ----------------------------------------------------------------------
       Local data: what the extension keeps on this computer, and deleting it
       ---------------------------------------------------------------------- */

    const mainView = document.getElementById('main-view');
    const dataView = document.getElementById('data-view');
    const dataList = document.getElementById('data-list');
    const dataTotal = document.getElementById('data-total');
    const footerSize = document.getElementById('data-entry-size');
    const deleteAllButton = document.getElementById('data-delete-all');

    const SETTINGS_KEYS = ['lbc_features', 'lbrnd_sound', 'lbc_imdb_level', 'lbc_bf_order']; // the switches: kept
    const IMDB_DATABASE = 'lbc-imdb'; // the background's, under IMDb data
    const ITEMS_SHOWN = 60;
    const openCategories = new Set();
    const filters = {};
    let stored = {};
    let imdbUsage = null;
    let leftovers = { local: {}, databases: [] };

    function askBackground(message) {
        return new Promise((resolve) => {
            try {
                chrome.runtime.sendMessage(message, (res) => {
                    void chrome.runtime.lastError;
                    resolve(res && res.ok ? res : null);
                });
            } catch (e) {
                resolve(null);
            }
        });
    }

    const readStorage = (keys) => new Promise(resolve => chrome.storage.local.get(keys, res => resolve(res || {})));
    const removeStored = (keys) => new Promise(resolve => chrome.storage.local.remove(keys, () => resolve()));

    // Read-modify-write of one stored object, removed altogether once empty
    async function editStored(key, edit) {
        const res = await readStorage(key);
        const value = res[key] && typeof res[key] === 'object' ? { ...res[key] } : {};
        edit(value);
        if (Object.keys(value).length) await new Promise(resolve => chrome.storage.local.set({ [key]: value }, () => resolve()));
        else await removeStored(key);
    }

    const encoder = new TextEncoder();
    const sizeOfStored = (key) => (key in stored ? encoder.encode(key + JSON.stringify(stored[key])).length : 0);

    /* What other versions may have left outside extension storage: the localStorage of the extension's
       pages (versions before 1.3.5 kept the sound switch there) and databases other than the IMDb one */

    async function otherDatabases() {
        try {
            return (await indexedDB.databases()).map(db => db.name).filter(name => name && name !== IMDB_DATABASE);
        } catch (e) {
            return [];
        }
    }

    function roughSize(value) {
        if (value === null || value === undefined) return 0;
        if (typeof value === 'string') return encoder.encode(value).length;
        if (typeof value !== 'object') return 8;
        if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return value.byteLength;
        if (value instanceof Blob) return value.size;
        return Object.keys(value).reduce((sum, key) => sum + key.length + roughSize(value[key]), 0);
    }

    function databaseSize(name) {
        return new Promise((resolve) => {
            const req = indexedDB.open(name);
            req.onupgradeneeded = () => req.transaction.abort(); // gone meanwhile: not created again
            req.onerror = () => resolve(0);
            req.onsuccess = () => {
                const db = req.result;
                const stores = [...db.objectStoreNames];
                if (!stores.length) {
                    db.close();
                    resolve(0);
                    return;
                }
                let total = 0;
                const tx = db.transaction(stores, 'readonly');
                stores.forEach((store) => {
                    const all = tx.objectStore(store).getAll();
                    all.onsuccess = () => { total += roughSize(all.result); };
                });
                tx.oncomplete = tx.onabort = () => {
                    db.close();
                    resolve(total);
                };
            };
        });
    }

    const deleteDatabase = (name) => new Promise((resolve) => {
        const req = indexedDB.deleteDatabase(name);
        req.onsuccess = req.onerror = req.onblocked = () => resolve();
    });

    async function readLeftovers() {
        const local = {};
        try {
            for (let i = 0; i < localStorage.length; i++) {
                const key = localStorage.key(i);
                local[key] = localStorage.getItem(key);
            }
        } catch (e) {}
        const names = await otherDatabases();
        const databases = await Promise.all(names.map(async name => ({ name, bytes: await databaseSize(name) })));
        return { local, databases };
    }

    async function removeLeftovers() {
        try { localStorage.clear(); } catch (e) {}
        await Promise.all((await otherDatabases()).map(deleteDatabase));
    }
    const asObject = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
    // Series progress is keyed by IMDb number (2085059), episode titles by IMDb ID (tt2085059)
    const tconst = (id) => (/^tt\d+$/.test(String(id)) ? String(id) : 'tt' + String(id).padStart(7, '0'));
    const imdbUrl = (id) => `https://www.imdb.com/title/${tconst(id)}/`;
    const seriesPageUrl = (id) => chrome.runtime.getURL(`series.html?id=${tconst(id)}`);
    const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

    function formatBytes(bytes) {
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1048576) return `${Math.round(bytes / 1024)} KB`;
        return `${(bytes / 1048576).toFixed(1)} MB`;
    }

    function formatDate(time) {
        if (!time) return '';
        const date = new Date(time);
        const sameYear = date.getFullYear() === new Date().getFullYear();
        return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
    }

    const formatRuntime = (minutes) => (minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`);

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    // Each category: the storage keys it owns, a line for each thing kept, and how to delete them
    function buildCategories() {
        const progress = asObject(stored.lbc_series_progress);
        const pages = asObject(stored.lbc_episode_pages);
        const runtimes = asObject(stored.lbc_runtimes);
        const missingRuntimes = asObject(stored.lbc_runtimes_missing);
        const recs = asObject(stored.lbc_recs);
        const filmMeta = asObject(stored.lbc_film_meta);
        const similar = asObject(stored.lbc_similar);
        const imdbOn = asObject(stored.lbc_features).imdb !== false;
        const ratingsOnly = stored.lbc_imdb_level === 'ratings';
        const friends = asObject(stored.lbc_best_friends);
        const activity = asObject(stored.lbc_bf_activity);
        const tags = asObject(stored.lbc_watchlist_tags);
        const owned = new Set([...SETTINGS_KEYS, 'lbc_series_progress', 'lbc_episode_pages', 'lbc_runtimes',
            'lbc_runtimes_missing', 'lbc_recs', 'lbc_film_meta', 'lbc_similar', 'lbc_best_friends', 'lbc_bf_activity',
            'lbc_watchlist_tags']);
        const otherKeys = Object.keys(stored).filter(key => !owned.has(key)).sort();
        const localBytes = (key) => encoder.encode(key + leftovers.local[key]).length;
        const leftoverItems = [
            ...Object.keys(leftovers.local).sort().map(key => ({
                name: key,
                detail: `${key === 'lbrnd_sound' ? 'the sound switch as versions before 1.3.5 saved it, no longer read' : 'left by another version'} · ${formatBytes(localBytes(key))}`,
                remove: () => { try { localStorage.removeItem(key); } catch (e) {} }
            })),
            ...leftovers.databases.map(db => ({
                name: db.name,
                detail: `database left by another version · ${formatBytes(db.bytes)}`,
                remove: () => deleteDatabase(db.name)
            }))
        ];
        const leftoverBytes = Object.keys(leftovers.local).reduce((sum, key) => sum + localBytes(key), 0)
            + leftovers.databases.reduce((sum, db) => sum + db.bytes, 0);
        const slugs = [...new Set([...Object.keys(runtimes), ...Object.keys(missingRuntimes)])].sort();

        // Progress saved before series names were kept: its ticked episodes' titles ("Series: Episode") give it
        const seriesFromEpisodes = (entry) => {
            for (const id of Array.isArray(entry.w) ? entry.w : []) {
                const page = asObject(pages[tconst(id)]);
                const colon = typeof page.t === 'string' ? page.t.indexOf(': ') : -1;
                if (colon > 0 && typeof page.p === 'string' && page.p.startsWith('/film/')) return { t: page.t.slice(0, colon), p: page.p };
            }
            return {};
        };

        return [
            {
                id: 'series',
                name: 'Series progress',
                note: 'The episodes you ticked and your rewatch counts, for each series. You made these: deleting a series starts it again from zero.',
                keys: ['lbc_series_progress'],
                count: plural(Object.keys(progress).length, 'series', 'series'),
                items: Object.entries(progress)
                    .sort((a, b) => (asObject(b[1]).at || 0) - (asObject(a[1]).at || 0))
                    .map(([id, raw]) => {
                        const entry = { ...seriesFromEpisodes(asObject(raw)), ...asObject(raw) };
                        const ticked = Array.isArray(entry.w) ? entry.w.length : 0;
                        const detail = [`${ticked}${entry.c ? ` / ${entry.c}` : ''} watched`];
                        if (entry.n) detail.push(`rewatch ${entry.n}`);
                        if (entry.at) detail.push(formatDate(entry.at));
                        return {
                            name: entry.t || `Series ${tconst(id)}`,
                            detail: detail.join(' · '),
                            // Its Letterboxd page, or the extension's page for series Letterboxd doesn't have
                            href: typeof entry.p === 'string' && entry.p.startsWith('/film/') ? `https://letterboxd.com${entry.p}` : seriesPageUrl(id),
                            confirm: true,
                            actions: entry.n ? [{
                                label: 'Reset rewatches',
                                run: () => editStored('lbc_series_progress', (all) => {
                                    if (!all[id]) return;
                                    all[id] = { ...all[id], n: 0 };
                                    if (!(all[id].w || []).length) delete all[id];
                                })
                            }] : [],
                            remove: () => editStored('lbc_series_progress', (all) => { delete all[id]; })
                        };
                    })
            },
            {
                id: 'friends',
                name: 'Best friends',
                note: 'The members you starred, and their latest films for Letterboxd\'s home page (read again after 20 minutes).',
                keys: ['lbc_best_friends', 'lbc_bf_activity'],
                count: plural(Object.keys(friends).length, 'friend'),
                items: [
                    ...Object.entries(friends)
                        .map(([username, raw]) => {
                            const entry = asObject(raw);
                            return {
                                name: entry.n || username,
                                detail: [`@${username}`, entry.at ? `starred ${formatDate(entry.at)}` : ''].filter(Boolean).join(' · '),
                                href: `https://letterboxd.com/${encodeURIComponent(username)}/`,
                                remove: async () => {
                                    await editStored('lbc_best_friends', (all) => { delete all[username]; });
                                    await editStored('lbc_bf_activity', (all) => { delete all[username]; });
                                }
                            };
                        })
                        .sort((a, b) => a.name.localeCompare(b.name)),
                    ...('lbc_bf_activity' in stored ? [{
                        name: 'Latest films',
                        detail: `of ${plural(Object.keys(activity).length, 'member')}, read from their RSS feeds`,
                        remove: () => removeStored('lbc_bf_activity')
                    }] : [])
                ]
            },
            {
                id: 'tags',
                name: 'Watchlist tags',
                note: 'Your own tags on films of your watchlist. They stay on this browser: Letterboxd never sees them.',
                keys: ['lbc_watchlist_tags'],
                count: plural(Object.keys(tags).length, 'film'),
                items: Object.entries(tags)
                    .map(([slug, raw]) => {
                        const entry = asObject(raw);
                        const list = Array.isArray(entry.t) ? entry.t : [];
                        return {
                            name: `${entry.n || slug}${entry.y ? ` (${entry.y})` : ''}`,
                            detail: list.join(' · ') || 'no tag',
                            href: `https://letterboxd.com/film/${encodeURIComponent(slug)}/`,
                            remove: () => editStored('lbc_watchlist_tags', (all) => { delete all[slug]; })
                        };
                    })
                    .sort((a, b) => a.name.localeCompare(b.name))
            },
            {
                id: 'episodes',
                name: 'Letterboxd pages',
                note: 'Which episodes (and series found in searches) have a Letterboxd page, and their titles. Looked up again when needed.',
                keys: ['lbc_episode_pages'],
                count: plural(Object.keys(pages).length, 'title'),
                items: Object.entries(pages)
                    .map(([id, raw]) => {
                        const entry = asObject(raw);
                        const page = typeof entry.p === 'string' && entry.p.startsWith('/film/') ? entry.p : null;
                        const episodePage = typeof entry.e === 'string' && entry.e.startsWith('/film/') ? entry.e : null; // a series'
                        return {
                            name: entry.t || tconst(id),
                            detail: page ? `${page.slice(6, -1)}${entry.found === 'title' ? ' · found by its title' : ''}`
                                : episodePage ? `series with episodes on Letterboxd, e.g. ${episodePage.slice(6, -1)}` : 'no Letterboxd page',
                            href: page ? `https://letterboxd.com${page}` : episodePage ? `https://letterboxd.com${episodePage}` : imdbUrl(id),
                            remove: () => editStored('lbc_episode_pages', (all) => { delete all[id]; })
                        };
                    })
                    .sort((a, b) => a.name.localeCompare(b.name))
            },
            {
                id: 'runtimes',
                name: 'Watch time',
                note: 'Runtimes of the films in your diary and watched films, for the Watch time stat. Read again from Letterboxd when needed.',
                keys: ['lbc_runtimes', 'lbc_runtimes_missing'],
                count: plural(slugs.length, 'film'),
                items: slugs.map(slug => ({
                    name: slug,
                    detail: runtimes[slug] > 0 ? formatRuntime(runtimes[slug]) : 'no runtime on Letterboxd',
                    href: `https://letterboxd.com/film/${encodeURIComponent(slug)}/`,
                    remove: async () => {
                        await editStored('lbc_runtimes', (all) => { delete all[slug]; });
                        await editStored('lbc_runtimes_missing', (all) => { delete all[slug]; });
                    }
                }))
            },
            {
                id: 'recs',
                name: 'Recommendations',
                note: 'Your last recommendations, and the film details read to work them out. Read again on the next run.',
                keys: ['lbc_recs', 'lbc_film_meta', 'lbc_similar'],
                items: [
                    'lbc_recs' in stored && {
                        name: 'Last recommendations',
                        detail: [Array.isArray(recs.items) ? plural(recs.items.length, 'film') : '', recs.user ? `for ${recs.user}` : '', formatDate(recs.at)].filter(Boolean).join(' · '),
                        remove: () => removeStored('lbc_recs')
                    },
                    'lbc_film_meta' in stored && {
                        name: 'Film details',
                        detail: `${plural(Object.keys(filmMeta).length, 'film')}: genres, themes, cast…`,
                        remove: () => removeStored('lbc_film_meta')
                    },
                    'lbc_similar' in stored && {
                        name: 'Similar films',
                        detail: `the lists of ${plural(Object.keys(similar).length, 'film')}`,
                        remove: () => removeStored('lbc_similar')
                    }
                ].filter(Boolean)
            },
            {
                id: 'imdb',
                name: 'IMDb data',
                note: imdbOn
                    ? `Ratings${ratingsOnly ? '' : ', series and episodes'} read from IMDb's public files (the files themselves aren't kept). While IMDb & episodes is on, they are read again when deleted: about ${ratingsOnly ? '9' : '300'} MB to download. What to keep is chosen under IMDb data, in the main view.`
                    : 'Ratings, series and episodes read from IMDb\'s public files. Deleted whenever IMDb & episodes is switched off.',
                keys: [],
                bytes: imdbUsage ? imdbUsage.bytes : 0,
                count: imdbUsage && imdbUsage.building ? 'updating…' : '',
                status: imdbUsage && imdbUsage.building ? 'downloading…' : '', // while nothing is stored yet
                items: imdbUsage ? [
                    imdbUsage.ratings && {
                        name: 'Ratings',
                        detail: `${plural(imdbUsage.ratings.count, 'title')} · ${formatBytes(imdbUsage.ratings.bytes)} · ${formatDate(imdbUsage.ratings.at)} (every week)`
                    },
                    imdbUsage.series && {
                        name: 'Series & episodes',
                        detail: `${plural(imdbUsage.series.count, 'series', 'series')}, ${plural(imdbUsage.series.episodes, 'episode')}${typeof imdbUsage.series.names === 'number' ? ` (${imdbUsage.series.names.toLocaleString('en-US')} titles)` : ''} · ${formatBytes(imdbUsage.series.blocksBytes)} · ${formatDate(imdbUsage.series.at)} (every month)`
                    },
                    imdbUsage.series && {
                        name: 'Episode index & series titles',
                        detail: `episode -> series for ${plural(imdbUsage.series.rated, 'rated episode')}, titles to search · ${formatBytes(imdbUsage.series.tableBytes + imdbUsage.series.titlesBytes)}`
                    },
                    imdbUsage.legacy && {
                        name: 'Previous version\'s files',
                        detail: `${formatBytes(imdbUsage.legacy.bytes)} · deleted once the new data is in`
                    }
                ].filter(Boolean) : [],
                removeAll: () => askBackground({ type: 'imdb:clear' })
            },
            {
                id: 'other',
                name: 'Other',
                note: 'Small things remembered between visits, and anything another version of the extension left.',
                keys: otherKeys,
                bytes: leftoverBytes,
                items: [...otherKeys.map(key => describeOtherKey(key)), ...leftoverItems],
                removeAll: () => removeLeftovers()
            }
        ];
    }

    function describeOtherKey(key) {
        const value = stored[key];
        const remove = () => removeStored(key);
        if (key === 'lbc_update') {
            const update = asObject(value);
            const detail = [update.checkedAt ? `last checked ${formatDate(update.checkedAt)}` : ''];
            if (update.dismissedVersion) detail.push(`notice for ${update.dismissedVersion} closed`);
            return { name: 'Update check', detail: detail.filter(Boolean).join(' · '), remove };
        }
        if (key === 'lbc_username') {
            return { name: 'Your username', detail: `${value} · for the Go to shortcuts, saved again when you visit Letterboxd`, remove };
        }
        if (key === 'lbc_access_notice') {
            return { name: 'IMDb access notice', detail: `closed until ${formatDate(asObject(value).dismissedUntil)}`, remove };
        }
        return { name: key, detail: formatBytes(sizeOfStored(key)), remove };
    }

    // A first click arms the button, a second one within 4 seconds runs it
    function confirmFirst(button, label, confirmLabel, run) {
        let timer = null;
        button.addEventListener('click', async () => {
            if (!button.classList.contains('is-confirm')) {
                button.classList.add('is-confirm');
                button.textContent = typeof confirmLabel === 'function' ? confirmLabel() : confirmLabel;
                timer = setTimeout(() => {
                    button.classList.remove('is-confirm');
                    button.textContent = label;
                }, 4000);
                return;
            }
            clearTimeout(timer);
            button.disabled = true;
            await run();
            await refreshData();
        });
    }

    function renderItem(item) {
        const row = el('li', 'data-item');
        const text = el('span', 'data-item-text');
        const name = el(item.href ? 'a' : 'span', 'data-item-name', item.name);
        name.title = item.name;
        if (item.href) {
            name.href = item.href;
            name.target = '_blank';
            name.rel = 'noopener';
        }
        text.appendChild(name);
        if (item.detail) {
            const detail = el('span', 'data-item-detail', item.detail);
            detail.title = item.detail;
            text.appendChild(detail);
        }
        row.appendChild(text);

        (item.actions || []).forEach(action => {
            const button = el('button', 'data-item-action', action.label);
            button.type = 'button';
            button.addEventListener('click', async () => {
                button.disabled = true;
                await action.run();
                await refreshData();
            });
            row.appendChild(button);
        });

        if (item.remove) {
            const button = el('button', 'data-item-del', '×');
            button.type = 'button';
            button.title = 'Delete';
            button.setAttribute('aria-label', `Delete ${item.name}`);
            if (item.confirm) {
                confirmFirst(button, '×', 'Delete?', item.remove);
            } else {
                button.addEventListener('click', async () => {
                    button.disabled = true;
                    await item.remove();
                    await refreshData();
                });
            }
            row.appendChild(button);
        }
        return row;
    }

    function renderItems(body, category) {
        const list = el('ul', 'data-items');
        const more = el('p', 'data-more');
        const fill = () => {
            const query = (filters[category.id] || '').trim().toLowerCase();
            const matching = query
                ? category.items.filter(item => `${item.name} ${item.detail || ''}`.toLowerCase().includes(query))
                : category.items;
            list.textContent = '';
            matching.slice(0, ITEMS_SHOWN).forEach(item => list.appendChild(renderItem(item)));
            if (matching.length > ITEMS_SHOWN) more.textContent = `${matching.length - ITEMS_SHOWN} more: filter to find one`;
            else more.textContent = query && !matching.length ? 'Nothing matches.' : '';
        };
        if (category.items.length > 8) {
            const filter = el('input', 'data-filter');
            filter.type = 'search';
            filter.placeholder = `Filter ${category.items.length.toLocaleString('en-US')}…`;
            filter.value = filters[category.id] || '';
            filter.addEventListener('input', () => {
                filters[category.id] = filter.value;
                fill();
            });
            body.appendChild(filter);
        }
        body.append(list, more);
        fill();
    }

    function renderData() {
        const categories = buildCategories();
        let total = 0;
        let anything = false;
        const boxes = categories.map(category => {
            const bytes = category.keys.reduce((sum, key) => sum + sizeOfStored(key), 0) + (category.bytes || 0);
            const filled = bytes > 0 || category.items.length > 0;
            total += bytes;
            anything = anything || filled;
            const open = openCategories.has(category.id);
            const box = el('div', 'data-cat');
            box.classList.toggle('is-open', open);
            box.classList.toggle('is-empty', !filled && !category.status);

            const head = el('div', 'data-cat-head');
            const toggle = el('button', 'data-cat-toggle');
            toggle.type = 'button';
            toggle.setAttribute('aria-expanded', String(open));
            toggle.append(
                el('span', 'data-cat-name', category.name),
                el('span', 'data-cat-meta', filled ? [category.count, formatBytes(bytes)].filter(Boolean).join(' · ') : (category.status || 'empty'))
            );
            toggle.addEventListener('click', () => {
                if (open) openCategories.delete(category.id);
                else openCategories.add(category.id);
                renderData();
            });

            const remove = el('button', 'data-del', 'Delete');
            remove.type = 'button';
            remove.title = `Delete all of ${category.name.toLowerCase()}`;
            remove.disabled = !filled;
            confirmFirst(remove, 'Delete', 'Sure?', async () => {
                if (category.keys.length) await removeStored(category.keys);
                if (category.removeAll) await category.removeAll();
            });
            head.append(toggle, remove);
            box.appendChild(head);

            if (open) {
                const body = el('div', 'data-cat-body');
                body.appendChild(el('p', 'data-note', category.note));
                if (category.items.length) renderItems(body, category);
                box.appendChild(body);
            }
            return box;
        });
        dataList.replaceChildren(...boxes);
        dataTotal.textContent = formatBytes(total);
        footerSize.textContent = formatBytes(total);
        deleteAllButton.disabled = !anything;
        if (!deleteAllButton.classList.contains('is-confirm')) deleteAllButton.textContent = 'Delete all data';
    }

    async function refreshData() {
        [stored, imdbUsage, leftovers] = await Promise.all([readStorage(null), askBackground({ type: 'imdb:usage' }), readLeftovers()]);
        renderData();
    }

    // Everything but the switches, whatever version stored it
    confirmFirst(deleteAllButton, 'Delete all data', () => `Click again to delete all ${dataTotal.textContent}`, async () => {
        const keys = Object.keys(await readStorage(null)).filter(key => !SETTINGS_KEYS.includes(key));
        if (keys.length) await removeStored(keys);
        await askBackground({ type: 'imdb:clear' });
        await removeLeftovers();
        deleteAllButton.classList.remove('is-confirm');
    });

    const showDataView = (show) => {
        mainView.hidden = show;
        dataView.hidden = !show;
        document.getElementById('open-data').hidden = show;
        if (show) refreshData();
        else loadMainView(); // the username or the update notice may be gone
    };
    document.getElementById('open-data').addEventListener('click', () => showDataView(true));
    document.getElementById('data-back').addEventListener('click', () => showDataView(false));

    loadMainView();
    refreshData(); // the size shown in the footer
});
