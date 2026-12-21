import { exportJWK, generateKeyPair, importJWK, type CryptoKey, type JWK } from 'jose';
import { TOKEN_ALGORITHM } from '@hub/contracts';

export interface ServiceKeyPair {
  privateJwk: JWK;
  publicJwk: JWK;
}

/** A new Ed25519 key pair for service tokens (or, for auth, identity assertions). */
export async function generateServiceKeyPair(): Promise<ServiceKeyPair> {
  const { privateKey, publicKey } = await generateKeyPair(TOKEN_ALGORITHM, {
    crv: 'Ed25519',
    extractable: true,
  });
  const [privateJwk, publicJwk] = await Promise.all([exportJWK(privateKey), exportJWK(publicKey)]);
  return {
    privateJwk: { ...privateJwk, alg: TOKEN_ALGORITHM },
    publicJwk: { ...publicJwk, alg: TOKEN_ALGORITHM },
  };
}

export async function importPrivateKey(jwk: JWK): Promise<CryptoKey> {
  if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || typeof jwk.d !== 'string') {
    throw new Error('Service private key must be an Ed25519 private JWK');
  }
  return (await importJWK(jwk, TOKEN_ALGORITHM)) as CryptoKey;
}

export async function importPublicKey(jwk: JWK): Promise<CryptoKey> {
  if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || 'd' in jwk) {
    throw new Error('Trusted keys must be Ed25519 public JWKs (without "d")');
  }
  return (await importJWK(jwk, TOKEN_ALGORITHM)) as CryptoKey;
}
