# BuildStation (optional fork module)

Browser → Delegatus server → BuildStation. The browser never calls BuildStation
(its CORS preflight answers no `Access-Control-Allow-*` headers, so a browser
call fails) and never holds the API key after saving it.

- `client.ts` calls `/api/fork/buildstation/…` only. It keeps whether the
  server holds a key (`keyConfigured`), not the key.
- `server/` is the server side: `handler.ts` (routes), `keyFile.ts` (the key,
  `statePath("buildstation/api-key")`, mode 0600), `upstream.ts` (one call with
  a timeout, four outcomes) and `allowlist.ts` (the only BuildStation paths and
  query parameters the proxy forwards).
- `src/app/api/fork/buildstation/[...path]/route.ts` is the one mount. It hands
  the request to `server/handler.ts`; every route passes `keysOwnerGate`.

| Route | Answer |
| --- | --- |
| `GET key` | `{ configured }`, never the value |
| `PUT key` `{ key }` | `{ state: "valid" \| "rejected" \| "unreachable", configured }`; only a valid key is saved |
| `DELETE key` | `{ configured }` |
| `GET\|POST proxy/<allowlisted path>` | BuildStation's JSON; errors carry `code`: `not_configured` (409), `rejected` (424), `unreachable` (502), `upstream` (its 4xx) |

States: 2xx is valid; 401/403 is rejected; a network error, a timeout, a
redirect, a 5xx or another non-2xx says nothing about the key and is
unreachable.

A key an earlier build kept in `localStorage` (`fork-buildstation-api-key`) is
moved once at start (`startKeySync`): a key the server already holds wins, a
valid one is saved, a rejected one is dropped, one that could not be checked
stays for the next start.

Remove the feature: delete this folder and `src/app/api/fork/buildstation/`,
and remove the lazy import of `bootstrap` in `HeaderMenu.tsx` and the
`fork.buildstation.*` strings.
