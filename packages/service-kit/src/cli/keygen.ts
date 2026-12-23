#!/usr/bin/env node
/* eslint-disable no-console -- a command-line tool that prints to the terminal */
import { generateServiceKeyPair } from '../auth/keys.js';

const service = process.argv[2] ?? 'service';
const { privateJwk, publicJwk } = await generateServiceKeyPair();
console.log(`# ${service}: SERVICE_JWT_PRIVATE_JWK (secret)`);
console.log(JSON.stringify({ ...privateJwk, kid: service }));
console.log(`# ${service}: public key for HUB_TRUSTED_JWKS["${service}"]`);
console.log(JSON.stringify({ ...publicJwk, kid: service }));
