#!/usr/bin/env node
/**
 * Signs a file with the ed25519 key the Tauri updater verifies, without needing
 * the `minisign` or `rsign` binaries. Accepts the key exactly as Tauri stores
 * it: a base64 minisign secret key box, or a PEM "PRIVATE KEY" that has to
 * stay unencrypted (the Tauri CLI signs what CI builds, this signs the
 * manifest, and both have to use the same key).
 *
 *   UPDATER_KEY=<key> node scripts/minisign.mjs --pubkey
 *   UPDATER_KEY=<key> node scripts/minisign.mjs <file> <out.sig> [version]
 *
 * `<out.sig>` receives the base64 signature box, which is what the updater
 * expects in a manifest; `<out.sig.txt>` receives the four line file the
 * `minisign`/`rsign` tools verify by hand.
 *
 * Two traps this file exists to handle:
 * - a PEM private key keeps the minisign key id in its own comment (the CLI
 *   puts it in the PKCS#8 seed too, but not every key does), and a fix key id
 *   means signatures that never verify;
 * - the updater refuses a signature whose trusted comment lacks
 *   `version:<release>`, so the version is part of the signed text.
 */
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

// ed25519 PKCS#8 with no parameters: the 32 byte seed follows this prefix.
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
// minisign's 'Ed' algorithm marker, the default for content signatures.
const ALGORITHM = Buffer.from('Ed', 'utf8');

function privateKeyOf(seed) {
  return createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8',
  });
}

/// The raw 32 byte ed25519 public key of a seed.
function publicKeyOf(seed) {
  const spki = Buffer.from(
    createPublicKey(privateKeyOf(seed)).export({ format: 'der', type: 'spki' }),
  );
  return spki.subarray(-32);
}

/// The minisign key id: the first 8 bytes of the public key, big endian.
function keyIdOf(seed) {
  return publicKeyOf(seed).subarray(0, 8);
}

/// Tauri lets a key be stored with literal backslash-n escapes (a secret in a
/// workflow reads that way), so turn them back into real line breaks.
function unquote(secret) {
  return secret.includes('\\n') ? secret.replace(/\\n/g, '\n') : secret;
}

/// Decodes the base64 minisign box Tauri stores as `untrusted comment` plus
/// value. Returns null when the string is not a box.
function minisignBox(secret) {
  const text = secret.includes(':') ? secret : Buffer.from(secret, 'base64').toString('utf8');
  const line = text
    .split('\n')
    .find((entry) => entry.trim() && !entry.startsWith('untrusted comment'));
  if (!line) return null;
  const box = Buffer.from(line.replace(/\s+/g, ''), 'base64');
  // A secret key box ends with the 8 byte key id and the 8 byte checksum.
  // ed25519 boxes carry the 32 byte seed and its public half (80 bytes); an
  // encrypted key carries 64 bytes of Curve25519 material (104 bytes), and the
  // Tauri CLI decrypts it with TAURI_SIGNING_PRIVATE_KEY_PASSWORD.
  if (box.length === 80 || box.length === 104) return box;
  // Tauri's own CLI writes the secret without the checksum (158 bytes for ed25519).
  if (box.length === 158) return Buffer.concat([box.subarray(0, 72), box.subarray(72, 80)]);
  return null;
}

/// Key id from the `trusted comment: minisign key <id>` and
/// `minisign public key: <16 hex>` lines of a PEM file.
function keyIdFromPem(pem) {
  const hex = pem.match(/minisign (?:public key|key): ([0-9A-F]{16})/i)?.[1];
  if (!hex) return null;
  // minisign prints the id as a little endian integer.
  return Buffer.from(hex, 'hex').reverse();
}

/**
 * The 32 byte ed25519 seed and the key id, from either key format.
 */
function readSecret(secret) {
  const key = unquote(secret.trim());
  if (key.includes('-----BEGIN')) {
    const der = Buffer.from(createPrivateKey(key).export({ format: 'der', type: 'pkcs8' }));
    if (!der.subarray(0, PKCS8_ED25519_PREFIX.length).equals(PKCS8_ED25519_PREFIX)) {
      throw new Error('the PEM key is not ed25519');
    }
    const seed = der.subarray(PKCS8_ED25519_PREFIX.length);
    if (seed.length !== 32) throw new Error('the PEM key looks truncated');
    const id = keyIdFromPem(key) ?? keyIdOf(seed);
    return { seed, id };
  }
  const box = minisignBox(key);
  if (!box) throw new Error('the key is neither a PEM key nor a minisign key box');
  // minisign stores the material first, then the key id and the checksum. The
  // unencrypted ed25519 secret is the 32 byte seed followed by its public
  // half, so the seed is what comes first.
  const id = box.subarray(box.length - 16, box.length - 8);
  return { seed: box.subarray(0, 32), id };
}

/// The base64 `[algorithm][key id][ed25519 key]` box Tauri's config holds.
function publicKeyBox(secret) {
  const { seed, id } = readSecret(secret);
  return Buffer.concat([ALGORITHM, id, publicKeyOf(seed)]).toString('base64');
}

/// The trusted comment the updater parses: it pins the signature to a version.
function trustedComment(version) {
  const timestamp = Math.floor(Date.now() / 1000);
  return `trusted comment: timestamp:${timestamp}\tfile:vektoris-update.json\tversion:${version}`;
}

async function main() {
  const [input, output, explicitVersion] = process.argv.slice(2);
  const secret = process.env.UPDATER_KEY;
  if (!secret || !secret.trim()) {
    console.error('minisign: UPDATER_KEY is empty');
    process.exit(1);
  }
  if (input === '--pubkey') {
    process.stdout.write(publicKeyBox(secret));
    return;
  }
  if (!input || !output) {
    console.error('usage: UPDATER_KEY=<key> node scripts/minisign.mjs --pubkey');
    console.error('       UPDATER_KEY=<key> node scripts/minisign.mjs <file> <out.sig> [version]');
    process.exit(1);
  }
  const { seed, id } = readSecret(secret);
  const privateKey = privateKeyOf(seed);
  const body = await readFile(input);
  const signature = sign(null, body, privateKey);
  const version = explicitVersion ?? JSON.parse(body.toString('utf8')).version;
  if (!version) throw new Error('no version to sign: pass it as the third argument');
  const comment = trustedComment(version);
  // The global signature covers comment and signature together, which is what
  // makes the version in the comment trustworthy.
  const global = sign(null, Buffer.concat([signature, Buffer.from(comment, 'utf8')]), privateKey);
  const box = Buffer.concat([ALGORITHM, id, signature]).toString('base64');
  await writeFile(
    `${output}.txt`,
    [
      'untrusted comment: signature from tauri secret key',
      box,
      comment,
      global.toString('base64'),
      '',
    ].join('\n'),
  );
  // The manifest embeds this box base64 encoded, one continuous line.
  await writeFile(output, box);
}

await main();
