# TalentFlow Sourcing (Chrome extension)

Manifest V3 extension that saves the profile you are looking at to TalentFlow
(Phase 6 / Module 7). It talks only to the public REST API (`/api/v1/open`)
with a **personal API key**; it has no other server and no analytics.

## What it does

1. **Connect**: enter the API address (e.g. `https://api.talentflow.app`) and a
   personal API key from *Settings → API & webhooks*. Give the key the scopes
   *Read candidates*, *Create and update candidates*, *Read jobs* and *Add
   candidates to jobs*. Chrome asks once for permission to reach that API
   origin, and only that origin.
2. **Read this page**: on click, reads the active tab (LinkedIn top card, or
   schema.org `Person` JSON-LD, or the page title, `mailto:` / `tel:` links and
   visible text) into an editable form. The page is never changed and nothing
   is read until you click.
3. **Duplicate check**: `POST /open/candidates/duplicates` (exact email, phone,
   LinkedIn; fuzzy name + company). Matches show a name and company, never
   contact details, with a link to the existing record.
4. **Save** as a candidate (`POST /open/candidates`, source LinkedIn or Other,
   source detail `Browser extension: <host>`), then **add to a job** from the
   open jobs (`POST /open/applications`).

## Build and load

```sh
pnpm --filter @talentflow/extension build   # → apps/extension/dist
```

In Chrome: `chrome://extensions` → Developer mode → *Load unpacked* → choose
`apps/extension/dist`. For the Chrome Web Store, zip the contents of `dist`
(`NODE_ENV=production` for a minified build without source maps).

## Security

- Permissions: `activeTab`, `scripting`, `storage`, plus one optional host
  permission (the API origin) requested when you connect.
- The key is kept in `chrome.storage.local` (this browser only, never synced),
  sent only as `Authorization: Bearer` to the configured API over https
  (plain http only for `localhost`), with `credentials: 'omit'` and
  redirects refused. "Forget this key" removes it; revoke it in TalentFlow too.
- The key can do only what its scopes and its owner's current permissions
  allow, and is rate-limited and metered like any API key.
- Page content is shown through `textContent` and input values only, under a
  strict extension CSP (`script-src 'self'`).
- Respect the terms of the sites you capture from: the extension reads only
  the page you are viewing, when you ask it to, and never crawls.

## Tests

`pnpm --filter @talentflow/extension test`: profile parsing (LinkedIn,
JSON-LD, plain pages, cleaning) and the API client (URL rules, key format,
payloads, errors).
