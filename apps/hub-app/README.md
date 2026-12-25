# hub-app

The client: React and TypeScript in a Tauri 2 shell. In M1 it runs as a web page.

```sh
corepack pnpm --filter hub-app dev
```

The screens still use fakes: the sign-in code is `123456` and every answer is invented. The real
auth and records clients are in `src/hub-clients.ts`; until the ai service exists (#7),
`src/notes-ai-client.ts` saves each chat message as a note behind the `AiClient` interface.

- The session, including the `deviceToken`, lives in memory only. A reload signs out. The native
  app will keep the device token in the secure storage of the operating system.
- The Tauri shell has no commands and no capabilities. CI builds it on Linux.
  `src-tauri/icons/icon.png` is a placeholder.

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
