# JellyMind — design plan

Status: draft for review · 2026-12-26 · builds on [../PLAN.md](../PLAN.md)

Companion file: [DESIGN.md](DESIGN.md) holds the visual system (colours, type, spacing, components).

## 1. What we are making

A streaming app with the layout everyone already knows, a hero on top and rows of artwork below,
where the rows are worth scrolling and the prompt is always one keystroke away.

It fixes three things we dislike in the stock Jellyfin clients and Wholphin:

| Problem today | What JellyMind does |
|---|---|
| Recommendations are poor: mostly "latest" and loose genre matches | Rows built from embeddings: similar titles, a taste profile per viewer, and themed groups found by clustering the library |
| Genre is a filter buried in a library view | Genre is a first-class destination and a first-class search term, combinable with other genres and with a prompt |
| Half-watched movies get lost among episodes | A dedicated **Finish watching** row for movies, separate from **Continue watching** for shows |

## 2. Principles

1. **Artwork leads.** The interface is near-black and quiet. Posters and stills carry the colour.
2. **Every row has a reason.** A personalised row says why it exists in one line under its title.
3. **AI is visible and correctable.** Anything a model produced is marked with the violet accent.
   The app shows how it read a prompt as chips that can be removed or changed.
4. **The prompt is everywhere.** Same bar on home, in a genre, on a title, in the player.
5. **It still works without AI.** No LLM configured: rows get plainer names. Index not built yet:
   rows fall back to what Jellyfin can answer directly. Nothing is ever just blank.
6. **One focus model.** Mouse, keyboard and D-pad move through the same focus order, so the TV app
   is a restyle of the desktop app.

## 3. Structure

**Top navigation (desktop):** logo · Home · Movies · Shows · Genres · My list · prompt bar ·
microphone · profile.

| # | Screen | Purpose |
|---|---|---|
| 1 | Connect and sign in | Find the server, sign in by password or Quick Connect |
| 2 | Who's watching | Pick the Jellyfin user |
| 3 | First run | Show index progress; the app is usable while it builds |
| 4 | Home | Hero plus rows |
| 5 | Card preview | Hover or focus state with actions and the match reason |
| 6 | Prompt overlay | Suggestions, genre chips, recent prompts |
| 7 | Listening | Voice capture state |
| 8 | Results | Plan chips, results with reasons, follow-up |
| 9 | Genres hub | All genres, themes found by clustering, and the collections on the server |
| 10 | Genre page | Rows and a filterable grid for one or more genres |
| 11 | Movie detail | Play or resume, metadata, cast, more like this |
| 12 | Series detail | Next episode, seasons, episodes, more like this |
| 13 | Player | Controls, skip intro, in-player prompt |
| 14 | End of title | Finished state with what to watch next |
| 15 | My list | Saved titles (favourites), everything in progress, and the viewer's playlists |
| 16 | Movies / Shows | Classic library grid with filters, as a fallback |
| 17 | Settings | Server, Core connection, AI providers, index status |
| 18 | Collection or playlist | One list from the server: its titles, Play all and Shuffle |

## 4. Home

### 4.1 Rows

| Order | Row | Reason line | Source | Card |
|---|---|---|---|---|
| 0 | Hero | Why it was picked | Best unwatched item from Top picks; up to five rotate | Full-width backdrop |
| 1 | Finish watching | "42 min left" per card | Jellyfin resume list, movies only | Landscape with progress |
| 2 | Continue watching | "S2 E5 · next up" per card | Jellyfin next up plus in-progress episodes | Landscape with progress |
| 3 | Top picks for you | "Based on what you watch and favourite" | Taste profile against unwatched items | Poster |
| 4 | Because you watched *X*, Because you saved *X* | Names the seed title | Vector neighbours of a recently finished title or of a favourite; up to three such rows | Poster |
| 5 | Theme rows | "Grouped by JellyMind from your library" | Library clusters, ordered by how close they are to this viewer's taste | Poster |
| 6 | Genre rows | "Your most-watched genre" | Viewer's top genres, ranked by taste within the genre | Poster |
| 7 | Recently added | Badge on cards that match taste | Jellyfin latest | Poster |
| 8 | Hidden gems | "Well rated, unwatched, close to your taste" | Rating floor plus taste score | Poster |
| 9 | Short on time | "Under 95 minutes" | Runtime filter plus taste score | Poster |
| 10 | Watch again | "You finished these a while ago" | Favourites and completed titles older than a year | Poster |
| 11 | From your list | "Saved, not watched yet" | Jellyfin favourites the viewer has not finished, newest first | Poster |
| 12 | Your playlists | Title count per tile | The viewer's Jellyfin playlists, including ones SmartLists made for them | List tile |
| 13 | Collections | Title count per tile | Collections on the server, ordered by closeness to the viewer's taste | List tile |
| 14 | Next in *collection* | "You watched 2 of 5" | The unwatched titles of a collection the viewer has started | Poster |

Rules:

- Rows 0 to 3 are fixed at the top. The rest are interleaved so that two rows of the same kind
  never sit next to each other.
- A row is hidden when it has fewer than four items. Finish watching and Continue watching show
  with any number.
- A title appears at most twice on the page. Adjacent rows may not share more than a third of
  their items.
- About fourteen rows in total. Rows below the fold load as they scroll into view.
- Home paints from the last cached layout immediately, then updates in place.

### 4.2 Card behaviour

- Resting poster cards show artwork only. Hover or focus scales the card and opens a preview:
  backdrop, title, year, runtime, rating, two-line overview, match reason, and actions (Play or
  Resume, Add to list, Not interested, More like this).
- **Not interested** removes the card with an Undo toast and feeds the taste profile.
- **Add to list** saves the title as a Jellyfin favourite, shown as a filled heart. The same
  button is on detail pages. In read-only mode it is saved on this device only.
- **More like this** opens Results seeded with that title.

## 5. Recommendations

This is the engineering behind section 4. It runs in JellyMind Core on the embeddings the build
plan already creates. All thresholds below are starting values to tune against the eval set.

### 5.1 Signals

| Signal | From | Weight |
|---|---|---|
| Finished | Jellyfin user data: `Played`, `PlayedPercentage`, `LastPlayedDate` | Positive, decays with age (half-life about 90 days) |
| Favourite, liked, rated | Jellyfin: `IsFavorite`, `Likes`, `Rating` | Strong positive, no decay |
| Saved but not watched | Favourite with nothing played | Same taste weight, and the title itself may be the hero or appear in From your list |
| In a playlist the viewer built | The viewer's own playlists, leaving out lists made by rules (SmartLists, marked `[Smart]`) | Mild positive |
| In a collection | Collection membership from the index | Not a taste signal. Used for Next in *collection* and for keeping a row from filling with one franchise |
| Rewatched | Jellyfin: `PlayCount` above 1 | Extra positive |
| Abandoned | Started, under 20% played, untouched for 30 days | Weak negative |
| Not interested | JellyMind's own feedback table | Strong negative for that title, weak for its neighbours |

Core reads watch history from Jellyfin on demand and caches it for a few minutes; the
`UserDataChanged` socket message clears the cache. The only per-user state Core stores itself is
the Not interested list.

### 5.2 Similar titles

Used by **More like this** and **Because you watched**. Replaces Jellyfin's own similar-items call.

1. Nearest neighbours of the title's embedding.
2. Re-rank: boost shared director, lead cast and genres; collapse episodes into their series; drop
   other entries from the same collection beyond the first.
3. Diversify so the list is not ten near-duplicates.
4. Hydrate through Jellyfin with the viewer's token, which also enforces permissions.

### 5.3 Taste profile

A viewer rarely has one taste, so the profile is several interest points, not one average.

1. Take the viewer's positively weighted titles.
2. Group their embeddings into up to five interests (fewer for a short history).
3. Score any candidate by its closeness to the nearest interest, minus a penalty for closeness to
   negatives, plus a small prior for community rating.
4. **Top picks** is the highest-scoring unwatched titles, diversified across interests so one
   interest cannot fill the row.

Cold start, with no history: order by community rating and recency, lead with the largest themes,
and offer an optional "pick three you like" step on first run.

### 5.4 Library themes (clustering)

This is what produces rows such as "Slow-burn space dramas" out of the library itself.

1. Cluster movie and series embeddings (not episodes) with spherical k-means at two levels: about
   ten broad themes, and fine themes of roughly 25 titles each, capped at 60 themes.
2. Drop clusters that are too small (under six titles) or too loose to be coherent.
3. Name each cluster. With an LLM: send the dozen most central titles with year, genres and a
   line of overview, and ask for a label of at most four words plus a one-line description. Reject
   a label that merely repeats a genre name. Without an LLM: label from the two most distinctive
   genres or tags plus a decade, for example "Sci-fi · Space · 2010s".
4. Re-cluster weekly or when the library changes by more than 5%. Match new clusters to old ones
   by centroid so names and row positions stay stable between runs.

Themes appear as home rows, as tiles in the Genres hub, and as sub-rows inside a genre page.

### 5.5 Explanations

Every recommended card carries a reason object: because-you-watched (with the seed title), theme
(with the label), genre, or taste. The UI renders it as the row reason line or the card's match
line. A recommendation with no stateable reason is not shown.

### 5.6 How we know it is good

- Offline: hide each viewer's most recent finished titles and check how often they reappear in the
  top twenty picks.
- Coverage and diversity: share of the library that ever surfaces; overlap between rows.
- A debug page listing every theme with its members and label, for a human sanity check.

## 6. Genres

- **Genres hub.** A grid of genre tiles, each with a four-poster collage and a title count,
  followed by a "Themes in your library" section of cluster tiles marked with the violet spark.
- **Genre page.** Header with the genre name and counts. A filter bar: Movies/Shows, Unwatched,
  decade, runtime, minimum rating, sort. Then sub-rows (Top picks in this genre, New, Hidden gems,
  themes inside this genre), then the full grid.
- **Combining.** Genre chips are multi-select. Sci-fi plus Comedy means titles that are both. The
  index performs the intersection.
- **In the prompt.** Typing "com" offers a "Genre: Comedy" chip as the first suggestion. "Funny
  sci-fi" becomes a Sci-fi genre chip plus a semantic "funny" chip. The prompt overlay shows the
  viewer's top genres as quick chips before anything is typed.
- **Everywhere else.** Genre names on detail pages and card previews link to the genre page.
- **Cleaning.** Jellyfin genre data is inconsistent ("Sci-Fi", "Science Fiction", "SciFi"). Core
  keeps an alias map so each genre appears once.

Source: `GET /Genres` for the list; the index for filtering and ranking.

### 6.1 Collections and playlists

JellyMind shows the collections and playlists that already exist on the server and does not
create any (PLAN.md section 3.4). Lists made by the SmartLists plugin are ordinary playlists and
collections, so they appear without special handling, with a small "Smart" tag.

- **Collections** sit on the Genres screen as a third band, "Collections", under genres and
  themes: all three are ways of grouping titles. The top navigation does not change.
- **Playlists** are personal, so they are a tab in My list: Saved · In progress · Playlists ·
  Finished.
- **Collection or playlist page.** Header with the name, a collage, the title count and total
  runtime, then Play all and Shuffle. A collection shows a poster grid in release order with
  watched marks. A playlist shows a numbered list in its own order and plays as a queue.
- **Channel-style playlists** (SmartLists can interleave shows like a TV channel) are playlists.
  Play all starts at the first unwatched item and carries on.
- **In the prompt.** "Play my Friday night playlist", "something from the heist collection",
  "from my list, under two hours". List names are offered as chips while typing.
- **On detail pages.** "Part of *collection*" links to the collection page.
- **Read only.** There is no create, rename, reorder or delete. Those are done in Jellyfin or in
  the SmartLists screen.

## 7. Finish watching

| Aspect | Design |
|---|---|
| What qualifies | Movies with a resume position. Jellyfin already applies the server's resume thresholds (minimum and maximum percentage, minimum duration), so the row uses `GET /UserItems/Resume` with `includeItemTypes=Movie` |
| Card | Landscape still, title, progress bar, time left, last watched ("3 days ago") |
| Order | Most recently watched first. A card with 15 minutes or less remaining gets an "Almost done" badge |
| Primary action | Click or Enter resumes immediately |
| Other actions | Start over · Mark as watched · Remove from row. Remove clears the resume position, with an Undo toast |
| Staleness | After 30 days untouched a card moves to the end of the row. After 90 days it leaves home but stays under My list → In progress |
| Size | Up to twelve cards. The row is hidden when empty |
| At the credits | When playback reaches the outro segment, the title is marked finished |
| When a movie is over | The end screen shows a similar movie, not yet watched, and starts it after 10 seconds. Back leaves, at any time |
| When an episode is over | The same with the next episode. After the last one, with the first unwatched episode of a similar show. In a playlist, with the next title in it |
| By prompt | "What was I watching", "finish that movie", "resume" |

Continue watching is the sibling row for shows. Its cards show the next episode ("S2 E5"), and
finishing an episode advances the card to the following one.

Played state changes go through Jellyfin (`/UserPlayedItems/{itemId}`,
`/UserItems/{itemId}/UserData`), so every other Jellyfin client stays in step.

## 8. Prompt and AI surfaces

| State | What the viewer sees |
|---|---|
| Idle | Pill in the navigation bar: spark icon, "Ask for anything to watch", microphone |
| Focused | Overlay panel: top-genre chips, recent prompts, three example prompts drawn from this library |
| Typing | Live results under the input from the first keystroke; genre and title suggestions on top |
| Listening | Waveform in violet, live transcript, "Release to search" |
| Understanding | Results already visible; chips animate in as the plan arrives |
| Results | Plan chips, result grid with a match reason per card, follow-up input |
| Command | Acts at once ("Resuming The Long Orbit") with an Undo toast if the match was uncertain |
| Nothing found | Says what was searched, offers to loosen one chip at a time |

Rules for the violet accent: it marks AI-named rows, plan chips, match reasons, the spark icon and
the listening waveform. It is never used for ordinary controls. A viewer should be able to tell
what the app inferred at a glance.

In the player the same prompt opens as a compact bar above the controls: "skip intro", "Spanish
subtitles", "what else is she in".

## 9. Platforms

| | Desktop | Mobile | TV |
|---|---|---|---|
| Navigation | Top bar | Bottom tabs: Home, Genres, Ask, My list | Left rail that expands on focus |
| Prompt | In the top bar; Cmd/Ctrl+K; hold Space to talk | Centre "Ask" tab; microphone prominent | Row zero on home; on-screen keyboard; voice where the platform allows |
| Card preview | Hover | Long-press sheet | Focus expands the card in place; details fill the area above the rows |
| Hero | 70% of viewport | Portrait poster hero | Full-bleed, metadata bottom-left |
| Type scale | Base | Base | 1.5× |
| Safe area | 48px gutter | 16px gutter | 5% on every edge |

## 10. States every screen needs

- **Loading:** skeleton shapes in the final layout. No full-screen spinners.
- **Empty:** says why and offers one next step.
- **Index building:** a slim status line; rows that need the index show a "getting to know your
  library" placeholder while Jellyfin-backed rows work normally.
- **Offline or server unreachable:** banner with Retry; cached home stays visible.
- **AI unavailable:** prompt falls back to plain search and says so once, quietly.
- **Read-only mode:** a small "Read-only" badge beside the profile avatar. Actions that would
  write (mark as watched, remove from row, favourite, playback progress) take effect on this
  device only, and their toast says "Saved here only, not sent to the server". Titles
  the window cannot play directly are converted on this machine, with no message. If that fails,
  the player says "This file can't be played here".
  See PLAN.md section 3.2.

Accessibility: text contrast of at least 4.5:1, a visible focus ring on everything focusable, full
keyboard operation, reduced-motion support, and captions settings reachable from the player.

## 11. Effect on the build plan

| Addition | Where |
|---|---|
| Finish watching, Continue watching and genre browsing using Jellyfin alone | Phase 1 |
| Similar titles from embeddings | Phase 2 |
| New phase: taste profile, clustering and naming, home row composer, Not interested | After remote mode, before prompt intelligence |
| Store tables: `clusters`, `item_clusters`, `user_feedback`, `genre_aliases` | Phase 2 schema |
| Favourites and My list, collection and playlist pages, play queue | Phase 1 |
| Collection membership in the index; rows from favourites, collections and playlists | Phases 2 and 4 |
| Core routes: `GET /v1/home`, `GET /v1/rows/{id}`, `GET /v1/genres`, `GET /v1/themes`, `POST /v1/feedback` | With the new phase |

PLAN.md has been updated to match.

## 12. Open design questions

| # | Question | Assumed until told otherwise |
|---|---|---|
| 1 | Is the teal and violet palette right for the brand? | Yes; change it in DESIGN.md and every screen follows |
| 2 | Should the hero autoplay a trailer when one exists locally? | No; still image only at first |
| 3 | Is a "pick three you like" step wanted on first run? | Optional and skippable |
| 4 | Should Not interested sync anywhere outside JellyMind? | No; stored in Core only |
| 5 | Is a kids profile or mode needed? | Not in the first release; Jellyfin parental limits still apply |
| 6 | Music and photos? | Out of scope for now; movies and shows only |
| 7 | Where do collections live in the navigation? | A band on the Genres screen, so the top bar stays as designed. A separate Lists link is the alternative |
| 8 | Should the app let viewers build playlists? | No; it shows what the server has (PLAN.md decisions 13 and 14) |
