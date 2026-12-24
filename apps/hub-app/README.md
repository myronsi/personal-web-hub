# hub-app

The client: React and TypeScript in a Tauri 2 shell. In M1 it runs as a web page.

```sh
corepack pnpm --filter hub-app dev
```

The auth and ai services are fakes: the sign-in code is `123456` and every answer is invented.
`src/clients.ts` holds the interfaces the real clients will implement.

- The session, including the `deviceToken`, lives in memory only. A reload signs out. The native
  app will keep the device token in the secure storage of the operating system.
- The Tauri shell has no commands and no capabilities, and its CSP is `default-src 'self'`. CI
  builds it on Linux. `src-tauri/icons/icon.png` is a placeholder.
