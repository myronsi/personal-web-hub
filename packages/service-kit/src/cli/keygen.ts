#!/usr/bin/env node
/* eslint-disable no-console -- a command-line tool that prints to the terminal */
import { generateServiceKeyPair } from '../auth/keys.js';

// Prints a new Ed25519 key pair for one service. Put the private JWK into that service's
// SERVICE_JWT_PRIVATE_JWK and the public JWK into HUB_TRUSTED_JWKS of every service.
// The output is a secret: write it to .env, never into the repository or a CI log.
const service = process.argv[2] ?? 'service';
const { privateJwk, publicJwk } = await generateServiceKeyPair();
console.log(`# ${service}: SERVICE_JWT_PRIVATE_JWK (secret)`);
console.log(JSON.stringify({ ...privateJwk, kid: service }));
console.log(`# ${service}: public key for HUB_TRUSTED_JWKS["${service}"]`);
console.log(JSON.stringify({ ...publicJwk, kid: service }));
