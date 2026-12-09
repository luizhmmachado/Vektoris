#!/usr/bin/env node
/**
 * Signs the Tauri update manifest with the same key the bundles were signed
 * with, so an installed app can prove an update really came from us.
 *
 * Runs after both desktop jobs finished, because the manifest lists the Linux
 * and the Windows asset at once.
 */
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

const run = promisify(execFile);
const BUNDLE_DIR = path.join('apps', 'desktop', 'src-tauri', 'target', 'release', 'bundle');
const OUTPUT = path.join('apps', 'desktop', 'src-tauri', 'target', 'latest.json');
const SIGNATURE = `${OUTPUT}.sig`;
const BODY = path.join('apps', 'desktop', 'src-tauri', 'target', 'update-body.json');
const SIGNER = path.join('scripts', 'minisign.mjs');

// Which release asset each platform installs. macOS is absent until the
// project owns an Apple certificate; entries without a bundle are skipped.
const TARGETS = [
  { platform: 'windows-x86_64', pattern: /[-_]setup\.exe$/ },
  { platform: 'linux-x86_64', pattern: /\.AppImage$/ },
];

function requireEnv(name) {
  const value = process.env[name];
  if (!value || !value.trim()) {
    console.error(`sign-updater: ${name} is empty`);
    process.exit(1);
  }
  return value;
}

/// Every file under the bundle directory, at any depth: uploaded artifacts
/// come back flattened, so the `nsis/` and `appimage/` folders are not
/// something this script can rely on.
async function walk(dir) {
  let entries = [];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await walk(full)));
    else found.push(full);
  }
  return found;
}

async function findAsset(target, files) {
  const file = files.filter((entry) => target.pattern.test(path.basename(entry))).sort()[0];
  if (!file) return null;
  const signature = (await readFile(`${file}.sig`, 'utf8')).trim();
  return { name: path.basename(file), signature };
}

async function main() {
  const endpoint = requireEnv('UPDATER_ENDPOINT').replace(/\/$/, '');
  requireEnv('UPDATER_KEY');
  const tag = requireEnv('RELEASE_TAG');
  const version = requireEnv('VERSION');
  const pubDate = process.env.PUB_DATE || new Date().toISOString();
  const notes = process.env.NOTES ?? '';

  const files = await walk(BUNDLE_DIR);
  const platforms = {};
  for (const target of TARGETS) {
    const asset = await findAsset(target, files);
    if (!asset) {
      console.warn(`sign-updater: no ${target.platform} bundle, skipping`);
      continue;
    }
    platforms[target.platform] = {
      signature: asset.signature,
      url: `${endpoint}/${tag}/${encodeURIComponent(asset.name)}`,
    };
  }
  if (Object.keys(platforms).length === 0) {
    console.error('sign-updater: no bundle to advertise');
    process.exit(1);
  }

  const manifest = { version, notes, pub_date: pubDate, platforms };
  // The updater verifies exactly these bytes against the signature below.
  const payload = JSON.stringify(manifest);
  await mkdir(path.dirname(BODY), { recursive: true });
  await writeFile(BODY, payload);
  // The signer signs a file; drop one left over from an earlier attempt.
  await rm(SIGNATURE, { force: true });
  // The version travels inside the signed comment: the updater refuses a
  // signature that cannot say which release it belongs to.
  await run('node', [SIGNER, BODY, SIGNATURE, version]);
  // The signer also writes the readable minisign text next to it; the value
  // the manifest needs is the base64 box it puts in the plain .sig file.
  const signature = (await readFile(SIGNATURE, 'utf8')).trim();
  if (!signature) {
    console.error('sign-updater: the signer produced no signature');
    process.exit(1);
  }

  await writeFile(OUTPUT, JSON.stringify({ ...manifest, signature }, null, 2));
  console.log(
    `sign-updater: wrote ${OUTPUT} for ${version} (${Object.keys(platforms).join(', ')})`,
  );
}

await main();
