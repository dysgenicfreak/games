# Canon Vault

A static game catalogue, personal play queue, and Backlog Runner arcade. The repository root contains a complete website with its catalogue, covers, fonts, and credits. Browsing and tracking work without a backend, network API keys, or a package install.

## Deploy to GitHub Pages

Commit the extracted files at the root of the repository on `main`. The top level should contain `index.html`, `catalogue.json`, `assets/`, and `.github/workflows/pages.yml`. Use Git for the initial upload so the workflow and all artwork travel together.

In **Settings → Pages → Build and deployment**, choose **GitHub Actions**. Push to `main` or run **Actions → Pages → Run workflow** on `main`. Open the URL reported by the **deploy** job. Pull requests run the same validation without publishing. The deployment uploads only the public files in `dist/`.

For branch-based hosting, the checked-in site also works with **Deploy from a branch → main → / (root)**. When choosing this method, disable the **Pages** workflow in the Actions tab to keep a single publisher. Keep the root `.nojekyll` file. For another static host, publish the contents of `dist/` after the build below. The site supports a domain root or a project path such as `/games/`. Its library, queue, and arcade links use URL fragments, so direct links and reloads need no server rewrites.

[GitHub Pages publishing settings](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

## Local preview

With Node.js 24 and npm, open PowerShell in the folder containing `package.json` and run the following command. Open the HTTP address it prints. Browser modules and catalogue loading require HTTP or HTTPS.

```powershell
npm run preview -- --base /games/ --dir .
```

Open [the project preview](http://127.0.0.1:4173/games/). Omit `--base /games/` for the domain root. Add `--port 4174` if the default port is busy. Ctrl+C stops the preview.

## Build and verify

```powershell
npm run build
npm test
npm run preview -- --base /games/ --dir dist
```

The offline build validates the source mappings and supplied cover files, regenerates the root catalogue, and assembles a clean `dist/`. Commit `catalogue.json` along with any editorial or snapshot changes. The tests compare the checked-in catalogue to the source data and exercise content delivery at both `/` and `/games/`. The preview selects `dist/` when available and otherwise serves the checkout. Use `--dir .` while editing the site directly.

| Path | Purpose |
| --- | --- |
| `index.html`, `assets/` | Page, browser modules, styles, icons, local fonts, and covers |
| `catalogue.json` | Generated browser data, committed for direct hosting |
| `artwork-sources.json` | Cover credits and dimensions used by the build and linked by the site |
| `data/games.json`, `data/snapshot.json` | Editorial records, stable IDs, and saved provider data |
| `scripts/`, `tests/` | Build, preview, optional provider clients, and regression tests |
| `.github/workflows/pages.yml` | Pull request checks and production deployment |

## Use the vault

Search by title, studio, year, or setup notes. Combine search with the genre and play-status filters, then sort by title, release year, or Steam rating. Titles without cover art have a built-in fallback. Story-time filtering appears when verified times are available. **Random pick** chooses a matching game you have yet to mark cleared.

Use a card's bookmark to queue a game. Select its title to see the full record, edition notes, and sources or to mark it cleared. In **Play queue**, reorder games, mix genres, or copy your list. **Export** and **Import** move your tracked games between browsers or site addresses. Import previews the merge and preserves existing statuses and queue order.

Progress, theme, and shortcut preferences are local to the browser and site origin. Existing Canon Vault saves use the same storage keys and game IDs. For another origin, export your progress at the old address first. Use `/` to search, `R` for a random pick, `?` for help, and `Esc` to close a dialog.

## Optional source refresh

A normal deployment uses the saved snapshot. For a live refresh of Wikidata, Steam, and any configured IGDB data, run:

```powershell
npm run build -- --refresh --write-snapshot
npm test
```

Set `WIKIMEDIA_USER_AGENT` to supply a contact address or project page. Set both `IGDB_CLIENT_ID` and `IGDB_CLIENT_SECRET` locally to retrieve story times. The default Pages workflow needs no provider secrets. `--refresh-time` limits a refresh to IGDB. Omitting `--write-snapshot` creates an experimental build in `dist/` and leaves the checked-in data intact. Provider endpoints are configured in `scripts/providers.json`.

Wikidata provides identity-checked release and studio data. Steam provides edition-matched purchaser review aggregates and, where available, a PC Metascore. IGDB supplies community main-story estimates. Bundled titles use a representative release and omit story duration. The queue totals known durations and counts titles with missing times separately.

[Wikidata API](https://www.mediawiki.org/wiki/Wikibase/API/en) · [Steam reviews API](https://partner.steamgames.com/doc/webapi/IUserReviewsService) · [IGDB time to beat](https://api-docs.igdb.com/#game-time-to-beat)

The [MIT license](LICENSE) covers the project code. Cover artwork belongs to the respective rights holders. [Artwork credits](artwork-sources.json) and [font licenses](assets/fonts/) accompany the site. [Wikidata structured data is CC0](https://www.wikidata.org/wiki/Wikidata:Licensing).
