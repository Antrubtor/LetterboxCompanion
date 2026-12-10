# 🎲 Letterboxd Companion (Watchlist Picker, Diary Stats & Follow Check)

A sleek, lightweight browser extension designed with **Letterboxd's authentic UI** that picks random movies from any watchlist with a smooth carousel animation, and visualizes your diary activity with GitHub-style heatmaps and comprehensive viewing statistics. On any Following / Followers page, it also shows who doesn't follow back (and who you don't follow back). Film pages get their IMDb rating, and series can be followed episode by episode, even the ones Letterboxd doesn't have.

## ✨ Features

- **Random picker** on any watchlist **or list**. On a friend's watchlist, pick only among the films you **both** want to see; on a list, only among the ones already in your watchlist.
- **Diary statistics**: watch time (hours spent watching, from each film's runtime), activity heatmap, streaks, average rating, rewatches, likes, reviews, distribution by day, month, rating and release decade, plus **On This Day** (what you watched on this date in previous years). View all time, one year, or any custom date range.
- **Film statistics** on any member's Films page (and its filters, e.g. a genre or decade): watch time, average rating, likes, reviews, distribution by rating and release decade. Tick **Count rewatches** to count every viewing logged in the diary in the total and the watch time.
- **Follow check**: who doesn't follow back and who you don't follow back, with Follow / Unfollow buttons on your own lists.
- **Taste compatibility**: on another member's profile, a match score based on the films you both rated, the films you both loved, your biggest disagreements, and their favorites you haven't seen yet.
- **Recommendations** on your own profile: films picked from your favorites (the top 10% of your ratings). The extension builds a taste profile from their genres, themes, directors, cast, countries and studios, then ranks the films Letterboxd finds similar to them, leaving out everything you've watched or added to your watchlist. Each pick shows why ("Because you loved…") and the tags it shares with your taste.
- **IMDb rating** on every film page, under Letterboxd's ratings (rating out of 10 and number of votes, linking to IMDb).
- **Episodes of series**: Letterboxd has a page either for a whole series (Chernobyl, Jujutsu Kaisen) or for single episodes (Black Mirror: San Junipero). Both get an **Episodes** block: the series' real name and every episode by season with its IMDb name and rating. Click a title to open the episode's Letterboxd page, or its IMDb page in a new tab when Letterboxd has none (marked ↗; ↻ marks the episodes not checked yet, which spins while their pages are looked for). Pages are found through their IMDb link, or else by the episode's title in Letterboxd's search (some pages only link to TMDB, like the episodes of Love, Death & Robots volume 4); they're looked up gently in the background, then remembered, and episodes without a page are checked again every two weeks. Previous / next episode links, and a progress tracker you tick by hand: when you're signed in and the episode has its own Letterboxd page, ticking it (or **Mark as watched**) also opens Letterboxd's own log window for it, so you choose whether to log it there. Shift-click ticks everything up to an episode without logging; "Start a rewatch" clears the ticks and counts the run. Specials IMDb doesn't number get their own tab.
- **Series only on IMDb in Letterboxd's search**: searching Letterboxd also searches the titles and original titles of IMDb's series (case and accents ignored, best known first). The series Letterboxd has nothing of show at the top of the results: no page of their own (linked to their IMDb ID) and none of their episodes, found by their IMDb IDs or titled "Series: Episode" with a real episode name (a film that only shares a series' name doesn't hide it). The best matches are checked one at a time, then remembered. One click opens the extension's page for the series, in Letterboxd's style: its title, original title, years, genres and IMDb rating, then the same Episodes block to follow your progress (its episodes link straight to IMDb).
- **Trailer on YouTube**: the YouTube logo next to Letterboxd's trailer link opens the video on YouTube in a new tab; when Letterboxd has no trailer, the logo searches YouTube.
- **Update notifications**: when a new release is out on GitHub, a notice links to it (closing it hides it for 24 hours). Firefox updates the extension by itself.
- **Popup**: shortcuts to every page with a feature (your watchlist, lists, diary, films, profile and network), and a switch for each feature.
- **Local data** (link at the bottom of the popup): everything the extension keeps on your computer, by category (series progress, Letterboxd pages of episodes, watch time runtimes, recommendations, IMDb data, other) with the space it takes. Delete it all, one category, or one thing at a time, e.g. a single series' progress, or just reset its rewatch count. **Delete all data** removes everything the extension stored, whichever version stored it: what other versions left behind is listed under Other. Your switches are kept, and your Letterboxd account is never touched.

### IMDb data

IMDb ratings, series and episodes come from [IMDb's public datasets](https://developer.imdb.com/non-commercial-datasets/) (`title.ratings`, `title.basics` and `title.episode`), for personal, non-commercial use. Your browser downloads them itself the first time you open a film page (about 300 MB, mostly IMDb's list of every title) and reads them as they arrive: the files themselves are never kept. What is kept locally, about 55 MB, is one base made from them:

- the rating and vote count of every rated title (1.7 million), read for each film page;
- for episode pages, which series each rated episode belongs to;
- each rated series (adult titles left out, about 140,000) in its own compressed block: title, original title, years, genres, its episodes with their season and number (only the rated ones for series past 500 episodes, like talk shows) and the names of its rated episodes;
- the titles of those series, for searching.

The ratings are read again every week (9 MB), the series and episodes every month; the previous data keeps working until the new one is complete. Nothing is sent anywhere and nothing is shared. Series progress is also saved on your browser only. Switching **IMDb & episodes** off in the popup stops it and deletes this data; **Local data** in the popup shows the space it takes and deletes it at any time (it downloads again on your next film page while the feature is on).

*Information courtesy of IMDb (https://www.imdb.com). Used with permission.*


---

## 📸 Screenshots

### 1. Watchlist Floating Button
![Watchlist Button](screenshots/1-watchlist-button.png)

### 2. Random Selection Reel
![Selection Reel](screenshots/2-selection-reel.png)

### 3. Movie Details Modal
![Movie Reveal](screenshots/3-movie-details.png)

### 4. Diary Statistics & Watch Time
![Diary Statistics](screenshots/4-stats.png)

### 5. Statistics Between Two Dates
![Custom Date Range](screenshots/5-stats-date-range.png)

### 6. Film Statistics (Films page, rewatches counted)
![Film Statistics](screenshots/6-film-stats.png)

### 7. Recommendations (your profile)
![Recommendations](screenshots/7-recommendations.png)

### 8. Follow Check (Following / Followers)
![Follow Check](screenshots/8-follow-check.png)
*Simulated data — all names are made up.*

### 9. Update Notification
![Update Notification](screenshots/9-update-notification.png)

### 10. Popup: Shortcuts & Settings
<img src="screenshots/10-popup-settings.png" alt="Popup settings" width="360">

### 11. IMDb Rating & YouTube Trailer (film page)
![IMDb rating and YouTube trailer](screenshots/11-imdb-rating.png)

### 12. Episodes of a Series (episode page)
<img src="screenshots/12-episodes.png" alt="Episodes block on Black Mirror: San Junipero" width="430">

### 13. Series Only on IMDb in Letterboxd's Search
![Series only on IMDb in the search](screenshots/13-imdb-search.png)

### 14. Series Page (a series Letterboxd doesn't have)
![Series page](screenshots/14-series-page.png)

### 15. Popup: Local Data
<img src="screenshots/15-local-data.png" alt="Local data" width="360">

---

## 🚀 Quick Install (Single-File)

Download the packaged extension from the **[Releases](https://github.com/Antrubtor/LetterboxCompanion/releases)** page and install it in seconds:

### Chrome / Brave / Edge / Opera
1. Download `letterboxd-companion-vX.X.X-chrome.zip` from Releases and unzip it.
2. Open `chrome://extensions/` and enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select the unzipped folder.
4. To update: replace the folder's files with the new release, then click the reload icon on the extension card. The extension tells you when a new release is out.

### Firefox
1. Download `letterboxd-companion-vX.X.X-firefox.xpi` from Releases (clicking it on GitHub only downloads it).
2. Open `about:addons`, click the gear icon › **Install Add-on From File…** and pick the downloaded file (or drag the file onto a Firefox window).
3. Confirm the install. The add-on is signed by Mozilla, so it stays installed after a restart, and Firefox installs new versions by itself.

Firefox 140 or later is required. To try an unreleased build, load the folder's `manifest.json` from `about:debugging#/runtime/this-firefox` › **Load Temporary Add-on…** (removed when Firefox restarts).

<details>
<summary>Maintainers: signing the Firefox build</summary>

Firefox only installs add-ons signed by Mozilla. The release workflow signs the `.xpi` as an unlisted (self-distributed) add-on and publishes the `updates.json` Firefox uses for automatic updates. It needs two repository secrets, from an [addons.mozilla.org API key](https://addons.mozilla.org/developers/addon/api/key/):

- `AMO_JWT_ISSUER`: the JWT issuer
- `AMO_JWT_SECRET`: the JWT secret

Without them the release still has the Chrome package, but no Firefox `.xpi`.
</details>

### Safari (macOS)
1. Download and unzip `letterboxd-companion-vX.X.X-chrome.zip`.
2. In Safari > **Settings** > **Advanced**, check **"Show features for web developers"**.
3. In Safari > **Develop**, check **"Allow Unsigned Extensions"**.
4. In Terminal, run Apple's extension converter:
   ```bash
   xcrun safari-web-extension-converter /path/to/folder
   ```
5. Open the project in Xcode, click **Run** (`⌘R`), and enable the extension in Safari > **Settings** > **Extensions**.
