/**
 * Letterboxd Companion: page of a series that may not be on Letterboxd (series.html?id=tt…).
 * Only what the local IMDb base holds: title, original title, years, genres, IMDb rating, then the
 * Episodes block with progress, the same one as on film pages.
 */
'use strict';

(async () => {
    const page = document.getElementById('page');
    const status = document.getElementById('status');
    const credit = document.getElementById('credit');

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = text;
        return node;
    }

    function link(className, text, href, newTab) {
        const a = el('a', className, text);
        a.href = href;
        if (newTab) {
            a.target = '_blank';
            a.rel = 'noopener';
        }
        return a;
    }

    // The search box searches Letterboxd (whose results then list series only on IMDb first)
    document.getElementById('search').addEventListener('submit', (ev) => {
        ev.preventDefault();
        const query = document.getElementById('search-input').value.trim();
        if (query) window.location.href = `${LBCEpisodes.LETTERBOXD}/search/${encodeURIComponent(query).replace(/%20/g, '+')}/`;
    });

    function showMessage(text, imdbId) {
        status.textContent = text;
        if (imdbId) status.append(' ', link('', 'Open it on IMDb ↗', LBCEpisodes.imdbUrl(imdbId), true));
    }

    const id = Number(String(new URLSearchParams(window.location.search).get('id') || '').replace(/^tt/, ''));
    if (!Number.isInteger(id) || id <= 0) {
        showMessage('No series given.');
        return;
    }

    // Switched off in the popup: no download from here
    const features = await new Promise(resolve => chrome.storage.local.get('lbc_features', res => resolve((res && res.lbc_features) || {})));
    if (features.imdb === false) {
        showMessage('IMDb & episodes is switched off in the extension\'s menu.', id);
        return;
    }

    let series;
    try {
        series = await LBCEpisodes.askWithProgress({ type: 'imdb:series', id }, (p) => {
            status.textContent = LBCEpisodes.describeProgress(p) || 'Loading the series…';
        });
    } catch (err) {
        if (err.code === 'permission') {
            showMessage('Your browser doesn\'t let the extension read IMDb\'s files yet.', id);
            const allow = el('button', 'sp-allow', 'Allow IMDb\'s files');
            allow.type = 'button';
            allow.addEventListener('click', async () => {
                const granted = await chrome.permissions.request({ origins: ['https://datasets.imdbws.com/*'] }).catch(() => false);
                if (granted) window.location.reload();
            });
            status.append(' ', allow);
        } else if (err.code === 'series-off') {
            showMessage('Series aren\'t kept: choose what to keep in the extension\'s menu, under IMDb data.', id);
        } else {
            showMessage(`IMDb data unavailable (${err.message}).`, id);
        }
        return;
    }
    if (series.missing) {
        showMessage('This series isn\'t in the IMDb data kept here: adult titles never are, and series IMDb has no rating for only with All series, under IMDb data in the extension\'s menu.', id);
        return;
    }

    const years = LBCEpisodes.seriesYears(series);
    document.title = `${series.title}${years ? ` (${years})` : ''} • Letterboxd Companion`;
    status.remove();

    // Header: what IMDb's files say about the series
    const head = el('section', 'sp-head');
    const poster = el('div', 'sp-poster');
    poster.setAttribute('aria-hidden', 'true');
    poster.appendChild(el('span', 'sp-poster-title', series.title));
    if (years) poster.appendChild(el('span', 'sp-poster-years', years));
    head.appendChild(poster);

    const info = el('div', 'sp-info');
    const title = el('h1', 'sp-title', series.title);
    if (years) title.append(' ', el('small', 'sp-years', years));
    info.appendChild(title);
    if (series.original) {
        const original = el('p', 'sp-original', 'Original title: ');
        original.appendChild(el('em', '', series.original));
        info.appendChild(original);
    }
    info.appendChild(el('p', 'sp-kind', 'TV series'));

    if (series.genres.length) {
        const genres = el('ul', 'sp-genres');
        series.genres.forEach(genre => genres.appendChild(el('li', '', genre)));
        info.appendChild(genres);
    }

    const rating = link('sp-rating', '', LBCEpisodes.imdbUrl(id), true);
    rating.title = 'The series on IMDb';
    rating.appendChild(el('span', 'sp-rating-service', 'IMDb'));
    if (typeof series.rating === 'number') {
        const score = el('span', 'sp-rating-score');
        score.append(el('strong', '', series.rating.toFixed(1)), el('span', 'sp-rating-scale', '/10'));
        rating.append(score, el('span', 'sp-rating-votes', `${series.votes.toLocaleString('en-US')} vote${series.votes === 1 ? '' : 's'}`));
    } else {
        rating.appendChild(el('span', 'sp-rating-votes', 'no rating yet'));
    }
    info.appendChild(rating);

    const links = el('p', 'sp-links');
    links.appendChild(link('sp-link', 'IMDb ↗', LBCEpisodes.imdbUrl(id), true));
    links.appendChild(link('sp-link', 'Search on Letterboxd', `${LBCEpisodes.LETTERBOXD}/search/${encodeURIComponent(series.title).replace(/%20/g, '+')}/`));
    // Its Letterboxd page, when a search found one
    await LBCEpisodes.loadPages();
    const known = LBCEpisodes.pageEntry(id);
    if (known && known.p) links.appendChild(link('sp-link is-letterboxd', 'On Letterboxd', `${LBCEpisodes.LETTERBOXD}${known.p}`));
    info.appendChild(links);
    head.appendChild(info);
    page.appendChild(head);

    credit.textContent = `Series, episodes and ratings: IMDb public data from ${new Date(series.updatedAt).toLocaleDateString()}, kept on this browser. ${LBCEpisodes.IMDB_CREDIT}`;

    // Episodes and progress (episode titles link to Letterboxd, looked up on click)
    if (!series.episodes.length) {
        page.appendChild(el('p', 'sp-no-episodes', 'IMDb lists no episodes for this series yet.'));
        return;
    }
    LBCEpisodes.mount({ container: page, series, compact: true, origin: LBCEpisodes.LETTERBOXD, lookups: false });
})();
