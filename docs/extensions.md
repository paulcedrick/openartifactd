# Extensions

An extension adds rules and services to openartifactd without changing it: limits on what a
workspace may add, who may make an account, email, extra routes and tables. A deployment that
needs them starts the app from its own entry file and hands it the extension. Without one, the app
behaves exactly as it does on its own, and every part below is optional.

```ts
// main.ts, in your own repository, next to a checkout of openartifactd at the same release
import { start } from "./openartifactd/src/start.ts";
import type { Extension } from "./openartifactd/src/extension.ts";

const extension: Extension = {
  name: "my-deployment",
  limits: { check: async (ws, action) => ({ ok: true }) },
};

await start({ extension });
```

Run it in place of `bun src/server.ts`, with the same settings. The types, with a comment on each
part, are in [src/extension.ts](../src/extension.ts).

```
 request ──> openartifactd ──────────────── asks ──────────────> extension
               invite, join, first sign-in    limits.check(ws, { kind: "member.add" })
               publish, doc version, image    limits.check(ws, { kind: "storage.add", bytes })
               pages domain sends a file      limits.check(ws, { kind: "traffic.serve", bytes })
               page or API reads versions     limits.historyDays(ws)
               sign-in not on the allow-list  signup.mayCreateAccount(applicant)
               new workspace                  signup.mayCreateWorkspace(user)
               invite, reset, sign-up         mailer.send(to, mail)
             ─────────────── tells, after ────────────────────> onEvent(event)
```

## Limits

`limits.check(ws, action)` is asked before something adds to a workspace:

| Action | Asked when |
| ------ | ---------- |
| `member.add` | an invite is made or accepted, a removed person is added back, and someone signs in for the first time on a one-workspace server |
| `storage.add` with `bytes` | a page version is published, a doc version is saved (by hand, by an agent, or after quiet edits), an image is added to a doc |
| `traffic.serve` with `bytes` | the pages domain is about to send one of the workspace's published files (a page, or its images, scripts and styles) to a browser or an agent. HEAD requests aren't asked |

It answers `{ ok: true }` or `{ ok: false, reason }`. A refusal stops the change before anything is
written, and the reason is shown as it is: say what the limit is ("This workspace has room for 3
people."). The API answers 403 with `error` and, when `links.upgrade` is set, `upgrade_url`; MCP
tools answer with the reason; the screens show it with an Upgrade button. A refused `traffic.serve`
gives the visitor a 429 "This page is paused" page with the reason and no link, since the visitor may
not be in the workspace. Quiet doc edits that a
limit refuses stay in the live doc and are saved as a version once there is room.

`traffic.serve` is asked on every file the pages domain sends, so answer it from memory:
`services.traffic.thisMonth(ws)` (from the `services` that `routes` receives) gives the bytes served
for the workspace this calendar month (UTC), from a count kept in memory and written to the
`page_traffic` table every 30 seconds. The usage screen shows the same number as "Page traffic".

`limits.historyDays(ws)` hides versions older than that many days from the viewer, the API and
MCP. Nothing is deleted, and the latest version always shows, so raising the limit brings them back.

`limits.describe(ws)` returns lines (`{ label, used, limit }`, with `unit: "bytes"` for sizes) that
the Usage screen shows above its numbers.

## Sign-up

`signup.mayCreateAccount(applicant)` is asked when the server's own settings refuse someone: a
GitHub account outside `GITHUB_ORG` and `GITHUB_USERS`, an OIDC account outside the allowed
emails and domains, and every address on the sign-up screen. People who already have an account are
let in without asking.

`signup.openSignUp: true` shows "Create an account" on the sign-in page. It needs email and password
accounts (`LOCAL_ACCOUNTS`, on by default) and a mailer: sign-up asks for an email, sends a link to
it, and the link sets the name and password. An address that already has an account gets an email
saying so instead of a second account. On a one-workspace server the new account joins the
workspace; with `WORKSPACES=many` it makes its own or waits for an invite.

`signup.mayCreateWorkspace(user)` is asked before someone makes a workspace (`WORKSPACES=many`).

## Email

`mailer.send(to, mail)` sends one email. `mail` has a `kind` (`invite`, `reset`, `signup`,
`account-exists`), a `subject`, a plain `text` ready to send and the `link` in it, so a mailer can
send the text as it is or use its own templates. With a mailer:

- invites and admins' reset links are emailed, and the People screen says so, with the link to copy
  in case it doesn't arrive;
- the sign-in page has "Forgot your password?", which emails a reset link if the address has an
  email and password account, and says the same either way;
- at most three emails an hour go to one address from the sign-up and forgot-password forms.

A failed send is logged and the screen falls back to the link to copy.

## Events

`onEvent(event)` is told after something happened: `account.created`, `workspace.created`,
`workspace.deleted`, `member.added`, `member.removed` and `usage.changed` (a page, version or file
added or deleted). It isn't awaited, and what it throws is logged and changes nothing.

## Routes and links

`routes(app, services)` adds routes to the app's Hono server. They are mounted after the app's own
routes, so they can't replace one, and before the screens. Their context has the same `user`, `ws`
and `role` as the app's routes, and `services` are the app's services.

`links` gives the app somewhere to send people: `upgrade(ws)` (the Usage screen and every refusal),
`billing(ws)` (the account menu and the Usage screen, for the workspace's owners and admins),
`terms` and `privacy` (under the sign-in and sign-up forms). A link that isn't set has no button.

## Migrations

`migrations` is a folder URL with the extension's own migrations, named like the app's
(`0001_what_it_does.sql`). They run after the app's, in the same way (one transaction, an advisory
lock), and are recorded in `extension_migrations`. Follow the app's rules
([migrations](migrations.md)): only add, so the release before still runs on the database; give the
extension's tables a prefix of their own, and never change the app's tables.

To run the app as a database user that can only read and write rows, set `MIGRATION_DATABASE_URL`
to a user that may change tables; migrations, the app's and the extension's, run as that user.
Then the database keeps each workspace's rows to that workspace (row-level security on the app's
workspace tables, migration 0011). An extension's routes get the same `db` as the app: query
workspace tables with `db.in(ws)`, and the extension's own tables as it likes (see `src/db.ts`).

## Keeping it working

`test/extension.test.ts` uses every part of this with a fake extension, so a change in the app that
breaks an extension fails there first. Build an extension against the same release as the app it
runs with.
