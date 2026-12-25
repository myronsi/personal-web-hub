# hub-app

The client: React and TypeScript in a Tauri 2 shell. In M1 it runs as a web page.

```sh
corepack pnpm --filter hub-app dev
```

The app talks to the real Hub through Traefik: auth for the first device, sign-in and refresh,
records for notes. There are no fake clients in the app; fakes live only in test files, and
`vite build` fails if a `*.test.*` file or anything under `src/testing/` ends up in the bundle.

## Hub origin

`VITE_HUB_ORIGIN` sets the Hub's origin at build time; the default is `http://127.0.0.1:8080`,
the local stack. The dev page runs on `http://localhost:5173`, so the stack needs
`HUB_CORS_ORIGINS=http://localhost:5173`.

The Tauri shell's CSP is `default-src 'self'; connect-src http://127.0.0.1:8080`: the page may
connect only to the Hub. A test keeps `connect-src` equal to the default origin. To build the
shell for another Hub, give both the same origin:

```sh
VITE_HUB_ORIGIN=https://hub.example.test corepack pnpm --filter hub-app tauri build --config \
  '{"app":{"security":{"csp":"default-src '"'"'self'"'"'; connect-src https://hub.example.test"}}}'
```

## Behaviour

- First device: "Set up this Hub" starts a TOTP enrolment and shows the QR code and the secret;
  the code from the authenticator app confirms it and signs in. Once the owner exists, the Hub
  answers 409 and the app asks for a sign-in instead.
- The device sent at sign-in is `web` in a browser; in Tauri the platform comes from the user
  agent (`windows`, `linux`, `android`).
- Until the ai service exists (#7), the chat saves each message as a note: the body is the text
  as sent, the title its first line, cut to 200 characters. The app shows only the card "Saved
  as a note", never an invented answer. This lives in `src/notes-ai-client.ts` behind the
  `AiClient` interface, so the ai client replaces that one file.
- The note id is a random UUIDv7 made before the first try and kept while the same text is
  retried, so a retry gets the same note back.
- An expired access token is refreshed once with the device token, and the request is repeated.
  Only a 401 on the refresh returns the app to sign-in. Any other failure (429, 5xx, no network,
  for example while a deploy restarts the stack) keeps the session and the typed text, shows "The
  Hub had an error. Try again.", and the next try refreshes again. A 401 that arrives after a
  refresh already succeeded is repeated with the new token, never refreshed a second time.
- Server answers, including bodies the app cannot parse, become `ApiError`; only a failed
  `fetch` reads as "Cannot reach the Hub".
- The session, including the `deviceToken`, lives in memory only. A reload signs out. The native
  app will keep the device token in the secure storage of the operating system.
- The Tauri shell has no commands and no capabilities. CI builds it on Linux.
  `src-tauri/icons/icon.png` is a placeholder.
