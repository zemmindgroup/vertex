# Google verification — proper fix for "Access blocked"

Error seen: **"Access blocked: Vertex has not completed the Google
verification process" (Error 403: access_denied)**, account
`zemmindgroup@gmail.com`.

This is **not a code bug and no new build can fix it**. It is the
publishing status of the Google Cloud project (`vertex-517413`):
while the OAuth app is in **Testing**, only accounts listed as
**test users** may grant access — owning the project does not count.
There are two different Google flows in Vertex, and they need two
different fixes. Do them in this order.

---

## Fix 1 — unblock yourself today (2 minutes, no build)

1. Open Google Cloud Console and select project **vertex-517413**
   (check the project picker — wrong project is the most common trap).
2. Go to **Google Auth Platform → Audience**.
3. Under **Test users → Add users**, add `zemmindgroup@gmail.com`
   (and every other account that must test Google sign-in / Google
   MCPs), then **Save** and confirm the addresses appear in the list.
4. Sign in again in Vertex with that exact account.

Limits while in Testing: maximum **100 test users**, and their
authorizations (including refresh tokens) **expire after 7 days** —
Google MCPs will ask to reconnect weekly. This is only a testing
bridge, not the public fix.

## Fix 2 — Google sign-in for everyone (login only)

Vertex login requests only `openid email profile`. Those are
non-sensitive: **no scope verification is needed**, the app just has
to be published.

1. **Google Auth Platform → Audience → Publish app**
   (status becomes **In production**).
2. **Branding**: app name `Vertex`, support email, app logo,
   home page `https://vertex.zemmind.com`, privacy policy and terms
   URLs (see "Website URLs" below), authorized domain
   `zemmind.com`.
3. Verify domain ownership of `zemmind.com` in Google Search
   Console with the same Google account that owns the project.
4. Submit **brand verification** if Google asks (needed to show the
   Vertex name/logo on the consent screen; it is the light review,
   not scope verification).

After publishing, any Google account can use **Continue with
Google**. Note: because the same project/client is also used for the
Google MCP scopes below, keep reading before promising public
Google MCP access.

## Fix 3 — Google MCPs for everyone (Gmail, Drive, Docs, …)

The 8 Google MCPs request sensitive and restricted scopes, e.g.
`gmail.readonly/compose/modify` and `drive.readonly` (**restricted**),
`documents`, `spreadsheets`, `presentations`, `calendar.events`,
`tasks`, `contacts.readonly` (**sensitive**). For the public, Google
requires:

1. App **In production** (Fix 2) with branding + verified domain.
2. **Data Access**: declare exactly the scopes Vertex requests —
   the list in `src/mcp.js` (`GOOGLE_SERVERS`) — no more, no less.
   Mismatched scopes are a common rejection reason.
3. Enable every product API **and** its MCP API in the project
   (Gmail, Drive, Docs, Sheets, Slides, Calendar, Tasks, People +
   the `*mcp.googleapis.com` services), and tick
   **"Use this client for an AI-powered agent"** on the OAuth client.
4. **Verification submission**: per-scope justification (why Vertex
   needs each scope, in plain language), a demo video showing the
   full OAuth flow inside Vertex and each scope being used, and the
   privacy policy explaining Google user data handling, retention,
   deletion, and Limited Use compliance.
5. **Restricted scopes (Gmail, Drive read) additionally require a
   CASA security assessment** by a Google-approved assessor, repeated
   annually. This takes weeks and usually costs money — plan for it;
   there is no code workaround.

Until verification is granted: unverified-app warning, a lifetime
cap of 100 new users granting sensitive/restricted access, and test
users only while in Testing. **Do not promise public Gmail/Drive
connect before this finishes.** Options if CASA is too heavy now:
ship the sensitive-only MCPs (Docs/Sheets/Slides/Calendar/Tasks/
Contacts) first after verification, and keep Gmail/Drive as
test-user-only until the assessment is done.

Recommended long-term shape: **two OAuth clients/projects** — one
published login-only client (basic scopes, never blocked), and one
Google-MCP client that goes through verification/CASA — so MCP
review can never block plain sign-in again.

## Website URLs Google will check

Google wants real, crawlable URLs on the authorized domain:

- Home: `https://vertex.zemmind.com/`
- Privacy: `https://vertex.zemmind.com/privacy`
- Terms: `https://vertex.zemmind.com/terms`

The website currently serves Privacy/Terms as hash routes
(`/#privacy`, `/#terms`). Hash URLs are commonly rejected or
unverifiable in review — publish real `/privacy` and `/terms` pages
(same content) **before** submitting, and make sure the privacy page
specifically covers Google user data (what is accessed via MCP, that
tokens stay encrypted on the user's computer, no sale/sharing,
Limited Use, how to revoke/delete).

## What Vertex code already does

- Login and Google MCP sign-in open the system browser with
  `prompt=select_account consent`, bounded timeouts, a Cancel button,
  and a clear message if Google blocks the account.
- No build, reinstall, or code change can bypass Google's testing /
  verification gate — only the steps above can.

## Split-client support in Vertex (implemented)

Vertex now supports the two-client shape above without another code
change: put the login-only client in GitHub Actions secrets
`VERTEX_GOOGLE_CLIENT_ID` / `VERTEX_GOOGLE_CLIENT_SECRET`, and the
Google-MCP client in `VERTEX_GOOGLE_MCP_CLIENT_ID` /
`VERTEX_GOOGLE_MCP_CLIENT_SECRET`. The build writes both into the
app; Google MCP sign-in uses the MCP client, plain Vertex sign-in
uses the login client. Until the MCP secrets are added, Vertex falls
back to the single current client.
