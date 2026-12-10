import { copyFile, mkdir, rm } from 'node:fs/promises';

// Obsidian installs exactly these files from a release; they are the only release assets.
const RELEASE_ASSETS = ['main.js', 'manifest.json', 'styles.css'];

// The folder name must stay equal to manifest.id for manual vault installations.
const folder = 'dist/super-productivity';
await mkdir(folder, { recursive: true });

// Build every distribution copy from the same files checked by npm run check.
for (const name of RELEASE_ASSETS) {
  // Release assets for Obsidian's installer, and a folder to copy into a test vault.
  await copyFile(name, `dist/${name}`);
  await copyFile(name, `${folder}/${name}`);
}

// Remove files from older packaging layouts so they cannot be uploaded by mistake.
for (const stale of [
  'dist/obsidian-super-productivity.zip',
  'dist/super-productivity-companion.zip',
  'dist/LICENSE',
  `${folder}/LICENSE`,
]) {
  await rm(stale, { force: true });
}
console.log(`Created release assets in dist/ and an install folder in ${folder}/.`);
