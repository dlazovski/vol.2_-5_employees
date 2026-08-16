# CompanyWall.com.mk scraper (n8n + ScrapingBee → Google Sheets)

An importable n8n workflow that scrapes company data from `companywall.com.mk`
for **one city per execution**, through ScrapingBee, into a single Google Sheet.

- **Importable workflow:** [`workflow/companywall-scraper.json`](workflow/companywall-scraper.json)
- Code node sources live in [`src/`](src) and are compiled into the workflow JSON by
  `npm run build`. Edit the sources, not the JSON.
- `npm test` runs the parser unit tests and a full offline simulation of a run.

---

## 1. One-time setup

### 1.1 ScrapingBee credential (the API key is never in the workflow)

In n8n: **Credentials → New → Query Auth**

| Field | Value |
|---|---|
| Name (of the credential) | `ScrapingBee api_key (HTTP Query Auth)` |
| Name (of the query parameter) | `api_key` |
| Value | your ScrapingBee API key |

Then open **Fetch Search Page** and **Fetch Profile Page** and select that
credential (the import ships a placeholder credential ID, so both nodes will
show "credential not found" until you pick yours once).

The key is sent by n8n as a query parameter at request time — it is not stored
in the node parameters, not in the URL, and not in the exported JSON.

### 1.2 Google Sheets

Create one spreadsheet, share it with the Google account behind your n8n
Google Sheets OAuth2 credential, and give it **two tabs with these exact header
rows** (header text must match character for character — n8n maps by header name):

`Companies` tab:

```
City | Company Name | EMBS | Tax Number | Email | Phone | Owners/Managers | NKZ | Address | Profile URL
```

`Errors` tab:

```
City | Profile URL | Error Message | Timestamp
```

Then select your Google Sheets credential on the five Sheets nodes
(`Read Existing Rows`, `Append Company Row`, `Append Error Row`,
`Append Search Error`, `Append Run Summary`).

### 1.3 Config node

Open **Config** and set `spreadsheet_id` once (the long ID from the sheet URL).
`sheet_tab` and `errors_tab` default to `Companies` and `Errors`.

---

## 2. Switching cities (the only thing you edit per run)

Open the **Config** node and change exactly two fields:

| Field | Example |
|---|---|
| `city_name` | `Штип` |
| `base_search_url` | the city's search URL **without** any `&p=` parameter |

Then click **Execute Workflow**. Nothing else changes between cities — the sheet,
the credentials and the tabs stay the same, and the `City` column keeps the runs
apart.

The workflow **refuses to start** if `base_search_url` still contains `&p=`
(it appends the page parameter itself) or if `city_name` is empty.

The remaining Config fields are tuning knobs you normally leave alone:

| Field | Default | Meaning |
|---|---|---|
| `start_page` | `1` | first page number to request |
| `max_pages` | `200` | hard safety cap on pagination |
| `append_page_param_on_page_one` | `true` | send `&p=1` on page 1 (see §5.3) |
| `delay_seconds` | `1.5` | pause before every ScrapingBee call |
| `spreadsheet_id` / `sheet_tab` / `errors_tab` | — | Sheets target |

### City URLs

| City | `c=` | Search URL |
|---|---|---|
| Штип | 1517 | `https://www.companywall.com.mk/prebaruvanje?cr=MKD&n=&mv=&r=2&c=1517&cp=&at=&area=&subarea=&sbjact=t&blckd=&dbf=&dbt=&type=&bly=2025&dsm[0].Code=201&dsm[0].From=0&dsm[0].To=0&dsm[1].Code=48&dsm[1].From=1&dsm[1].To=5&dsm[-1].Code=0&dsm[-1].From=0&dsm[-1].To=0&distinctcodes=&xpnd=true` |
| Радовиш | 2283 | same pattern with `r=7&c=2283` |
| Струмица | 2307 | same pattern with `r=7&c=2307` |
| Валандово | 2204 | same pattern with `r=7&c=2204` |
| Богданци | 2197 | same pattern with `r=7&c=2197` |
| Дојран | 2705 | same pattern with `r=7&c=2705` |
| Гевгелија | 2215 | same pattern with `r=7&c=2215` |
| Пробиштип | 1469 | same pattern with `r=2&c=1469` |
| Кочани | 1428 | same pattern with `r=2&c=1428` |
| Виница | 1381 | same pattern with `r=2&c=1381` |
| Македонска Каменица | 1443 | same pattern with `r=2&c=1443` |
| Делчево | 1400 | same pattern with `r=2&c=1400` |
| Берово | 1371 | same pattern with `r=2&c=1371` |

Paste your own full URLs — the `r=` region and `c=` city values are the only
parts that differ between them.

> **Run one city at a time.** The pagination state lives in the workflow's static
> data, so two executions of *this* workflow running concurrently would share it.
> Sequential runs are fine (state is reset at the start of every run).

---

## 3. What each node does

### Setup

| Node | Role |
|---|---|
| **Manual Trigger** | You start each city run by hand. |
| **Config** | The only node you edit per city (§2). |
| **Read Existing Rows** | Reads the whole `Companies` tab so already-scraped EMBS values are known before anything is written. `Always Output Data` is on, so an empty sheet still starts the run. |
| **Init Run** | Validates the config, resets the run state, and builds the EMBS deduplication set from the sheet. |

### Pagination loop (`Build → Fetch → Parse → Done?`)

| Node | Role |
|---|---|
| **Build Search Request** | Builds `base_search_url + "&p=" + page` and decides `render_js` for this attempt. |
| **Fetch Search Page** | ScrapingBee call. Retry on fail: 3 attempts, 5 s apart. Response taken as raw text. |
| **Parse Search Page** | Extracts every `/kompanija/…` link, records the page in the QC log, and decides `next_page` / `retry_js` / `done`. |
| **Pagination Done?** | `done` → move on to the profiles; anything else → **Wait Between Pages** → back to **Build Search Request**. |
| **Wait Between Pages** | `delay_seconds` pause between page requests. |

The loop stops on the first of: **zero links**, **zero *new* links** (the site
clamping `p` to the last page, or a footer that always shows the same companies),
**page identical to the previous one**, an explicit *нема резултати* marker, or
`max_pages`. An iteration guard stops it regardless if anything unexpected happens.

The "showing X results" number is parsed when present and logged per page
(`reported_total_count`) for sanity-checking — it is never used as the stop
condition.

### Profile loop

| Node | Role |
|---|---|
| **Emit Profile URLs** | Turns the collected, de-duplicated URLs into one item each. |
| **Any Profiles Found?** | Zero URLs for a whole city → **Build Search Error Row** → `Errors` tab, with the per-page log, instead of a silent empty run. |
| **Loop Over Profiles** | Batches of 1 — one company at a time. |
| **Wait Between Profiles** | `delay_seconds` pause before every profile fetch. |
| **Build Profile Request** | First attempt `render_js=false`; on retry `render_js=true`. |
| **Fetch Profile Page** | ScrapingBee call. 3 retries, 5 s apart. On final failure the item leaves through the node's **error output** rather than stopping the run. |
| **Parse Profile** | Extracts the ten output fields. Never throws — a bad page becomes an `Errors` row. |
| **Needs JS Retry?** | No EMBS from the plain HTML → one retry with `render_js=true`, then never again. |
| **Parse OK?** | `ok` → dedup; `parse_failed` → `Errors` tab. |
| **Filter New EMBS** | Marks (never drops — dropping would stall the batch loop) rows whose EMBS is already in the sheet or was already appended in this run. |
| **Is New Company?** | New → **Append Company Row**; duplicate → straight back to the loop. |
| **Append Company Row** | Appends one row to `Companies` in the fixed column order. |
| **Build Error Row** / **Append Error Row** | `City, Profile URL, Error Message, Timestamp` for both HTTP failures and parse failures, then the loop continues. |
| **Run Summary** / **Append Run Summary** | After the last company, writes one QC line to the `Errors` tab (see §4). |

### Deduplication

Two layers, both keyed on EMBS: the sheet snapshot read at the start of the run,
plus everything appended during the run. Profile URLs are also de-duplicated
across pages before any profile is fetched, so a company listed on two pages is
fetched once. `Append` mode is used rather than `Append or Update` — existing
rows are never rewritten.

---

## 4. Reading the QC summary

Every run appends one row to the `Errors` tab that looks like:

```
QC SUMMARY | search pages=7 (js retries=0) | profiles found=134 parsed=132 (js retries=2)
| appended=130 duplicates skipped=2 errors=2 | blank fields: email=41 phone=12 address=3
```

`blank fields` is the early warning for markup drift: a field that is blank on
more than half the pages (other than `email`/`phone`, which are genuinely absent
for many companies) is called out explicitly as
`VERIFY SELECTOR: "<field>" blank on NN% of pages`.

---

## 5. Assumptions to verify before a large run

The live site is not reachable from the environment this was built in, so **no
selector here was confirmed against real HTML**. The parsers were written to
survive that: none of them depends on a single class name. Each field is resolved
through a tier list — attribute hints (`itemprop`, `class*=address`,
`href="mailto:"`, `href="tel:"`) → label/value text pairs (`ЕМБС`, `ЕДБ`, `НКЗ`,
`Е-ПОШТА`, `ТЕЛ`, `Адреса`) → whole-page regex — and every field records which
tier produced it. A field that no tier can resolve is left blank; only a missing
**EMBS** turns a company into an `Errors` row.

**Do a 1-page trial run first:** set `max_pages` to `1`, execute, then check the
output of **Parse Search Page** and the resulting sheet rows.

### 5.1 Search results (check the **Parse Search Page** output)

| Assumption | How to check | If wrong |
|---|---|---|
| Profile links look like `/kompanija/<slug>/<id>` | `strict_link_pattern` should be `true` | If `false`, the parser fell back to a looser `/kompanija/` match and may be picking up non-profile links |
| The result list is server-rendered | `render_js` should be `false` on every page | If every page retries with JS, make `render_js=true` the default in both HTTP nodes (query parameter `render_js`) |
| Nav/footer links do not pollute the results | compare `links_on_page` with the number of companies actually shown on that page | If it's inflated by a fixed set of "popular companies", the run still terminates (the *zero new links* rule), but per-page counts will read high |
| The reported total matches what you collect | compare `reported_total_count` with the number of rows appended plus duplicates | A big gap means pagination stopped early — check `stop_reason` |

### 5.2 Profile pages (check the first ~20 rows in the sheet)

| Field | Assumption |
|---|---|
| Company Name | `<h1>`, else `og:title`, else `<title>` minus the "CompanyWall" suffix |
| EMBS | a visible `ЕМБС` label next to a 6–9 digit number |
| Tax Number | a visible `ЕДБ` label next to `MK` + 13 digits (or 12–15 digits) |
| Email | `mailto:` links first; falls back to an `Е-ПОШТА` label, then a page-wide email regex. CompanyWall's own addresses are filtered out |
| Phone | `tel:` links first (**anchor text** preferred over the `tel:` payload), falls back to a `ТЕЛ`/`Телефон`/`Моб` label. Multiple numbers joined with `;` |
| Owners/Managers | role words (`Сопственик`, `Управител`, `Содружник`, `Директор`, `Застапник`, …) appearing as `Role: NAME`, as a heading above a list of names, or as `NAME – Role`. Percentages captured whether on the same line or the next one. Entries joined with `; ` |
| NKZ | `НКЗ` label, else `НКД`, else `Дејност`. A bare code (`47.73`) is joined with the description on the following line |
| Address | `Адреса` label, else an `itemprop="address"`/`class*="address"` element, else the first line containing `ул./бул./бб/нас.` near the header |

The most likely thing to need adjusting is **Owners/Managers**: if the site
renders ownership as a table with a `Функција` column header rather than a role
next to each name, the role words never appear beside the names and the column
will come back blank. The QC summary will say so on the first run.

### 5.3 Pagination page 1

The workflow sends `&p=1` for page 1 to keep every page uniform. Verify once that
the base URL alone and the base URL with `&p=1` return the same first page; if
they differ, set `append_page_param_on_page_one` to `false` in **Config** and the
first request goes out without the parameter.

### 5.4 If ScrapingBee gets blocked

Add query parameters to the two HTTP nodes: `premium_proxy=true` and
`country_code=mk`. Cost note: a plain request is 1 credit, `render_js` is 5, and
premium proxies cost more — with 250 000 credits and a plain-first strategy this
is not a constraint, but a workflow that silently retries every page with JS
would burn 5× more than expected, which is what the `js retries` counter in the
QC summary is for.

---

## 6. Working on the code

```bash
npm test          # parser assertions + rebuild + full offline simulation
npm run build     # regenerate workflow/companywall-scraper.json from src/
```

- `src/lib/parsers.js` — all HTML parsing. Dependency-free on purpose: n8n Code
  nodes cannot `require('cheerio')` unless the instance sets
  `NODE_FUNCTION_ALLOW_EXTERNAL`, which is not available on n8n Cloud.
- `src/nodes/*.js` — one file per Code node. Files carrying the
  `// @inline ../lib/parsers.js` marker get the library inlined at build time, so
  each Code node in n8n is self-contained.
- `scripts/simulate-run.js` — runs the Code nodes **as they appear in the built
  workflow JSON** against the fixtures, with ScrapingBee and Sheets mocked. It
  covers a 3-page pagination run, a JS-only page, a hard HTTP failure, a
  ScrapingBee error body, and a duplicate EMBS.

The fixtures are hand-written approximations of three plausible markup styles.
They prove the parsers are not tied to one layout; they do **not** prove the
selectors match the live site. Once you have a real page, save it into
`fixtures/` and add assertions — that is the fastest way to lock in the real
structure.
