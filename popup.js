// Popup Script
document.addEventListener('DOMContentLoaded', () => {
    const toggleSound = document.getElementById('toggle-sound');
    const featureToggles = document.querySelectorAll('.feature-toggle');

    const tiles = document.querySelectorAll('.page-tile');

    // Tiles of switched-off features stay clickable but are dimmed
    const dimTiles = (features) => {
        tiles.forEach(tile => tile.classList.toggle('is-off', features[tile.dataset.feature] === false));
    };

    // Preferences live in extension storage so content scripts on letterboxd.com can read them
    const loadMainView = () => {
        chrome.storage.local.get(['lbrnd_sound', 'lbc_features', 'lbc_username'], (res) => {
            toggleSound.checked = res.lbrnd_sound !== false;

            // Every feature is on unless switched off here
            const features = res.lbc_features || {};
            featureToggles.forEach(input => {
                input.checked = features[input.dataset.feature] !== false;
            });
            dimTiles(features);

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
        });
    });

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

    const SETTINGS_KEYS = ['lbc_features', 'lbrnd_sound']; // the switches: kept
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
        const owned = new Set([...SETTINGS_KEYS, 'lbc_series_progress', 'lbc_episode_pages', 'lbc_runtimes',
            'lbc_runtimes_missing', 'lbc_recs', 'lbc_film_meta', 'lbc_similar']);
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
                    ? 'Ratings, series and episodes read from IMDb\'s public files (the files themselves aren\'t kept). While IMDb & episodes is on, they are read again when deleted: about 300 MB to download.'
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
                        detail: `${plural(imdbUsage.series.count, 'series', 'series')}, ${plural(imdbUsage.series.episodes, 'episode')} · ${formatBytes(imdbUsage.series.blocksBytes)} · ${formatDate(imdbUsage.series.at)} (every month)`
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
