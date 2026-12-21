export class DecryptionError extends Error {
  constructor(message = 'Decryption failed: wrong key, wrong associated data or corrupted data') {
    super(message);
    this.name = 'DecryptionError';
  }
}
