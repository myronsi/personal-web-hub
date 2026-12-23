# @hub/crypto

Encryption of local data on clients (desktop and Android WebView). Pure JavaScript on audited
`@noble/*` libraries, no native modules; random numbers from Web Crypto. Decisions: ADR 034.
There is no password vault here.

## Sealed blobs

```ts
const key = generateKey();
const sealed = encrypt(key, plaintext, aad);
const plaintext = decrypt(key, sealed, aad);
const text = decryptText(key, encryptText(key, 'note', recordId), recordId);
```

- XChaCha20-Poly1305, 256-bit key (`KEY_LENGTH`). The 192-bit nonce (`NONCE_LENGTH`) is random
  for every message, so no counter is needed.
- Layout: `format (1 byte) | nonce (24 bytes) | ciphertext | tag (16 bytes)`.
  `FORMAT_XCHACHA20_POLY1305_V1 = 0x01`; a new algorithm or layout gets a new format byte.
- The format byte is part of the authenticated data, so a blob cannot be relabelled.
- `aad` (associated data, for example a record id) is authenticated but not stored: decrypting
  with a different `aad` fails.
- `decrypt` throws `DecryptionError` if anything does not match.
- `encryptText`/`decryptText` work with UTF-8 strings and base64url text for `TEXT` columns.
- Keep data keys in the OS keystore, never next to the data.

## Keys from a passphrase

```ts
const salt = generateSalt();
const key = await deriveKeyFromPassphrase(passphrase, salt, { onProgress });
const tableKey = deriveSubkey(deviceKey, 'records-cache');
```

- Argon2id. `DEFAULT_ARGON2ID_PARAMS`: 64 MiB (`memoryKiB`), 3 `iterations`, `parallelism` 1
  (RFC 9106, second recommended option, parallelism 1 for JavaScript). Store the params and
  the salt next to the encrypted data.
- `MIN_ARGON2ID_PARAMS` (19 MiB, 2 passes, the OWASP minimum) is the lowest accepted;
  `allowWeakParams: true` exists only for tests.
- Salt: at least `SALT_LENGTH` (16) bytes.
- Derivation runs asynchronously in small steps, so a UI stays responsive.
- `deriveSubkey` is HKDF-SHA256 for independent subkeys from a high-entropy key, for example
  one key per local table from the device key. `purpose` must be unique per use; it is
  prefixed with `personal-web-hub:`.

## Bytes

`bytesEqual` (constant time), `concatBytes`, `toBase64Url`/`fromBase64Url` (RFC 4648 §5,
no padding), `utf8ToBytes`, `bytesToUtf8`, `randomBytes`, `wipe` (overwrites a key buffer with
zeros once it is no longer needed; best effort in JavaScript).
