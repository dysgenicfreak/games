/** Package the public site into dist/. Offline and saved refreshes also update the root catalogue. */
import { cp, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileCatalogue } from './catalogue.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const flags = new Set(process.argv.slice(2));

async function build() {
  // Serialize publishers so a refresh and an offline build cannot overwrite each other's output.
  const lock = join(root, '.build-lock');
  try {
    await mkdir(lock);
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('Another build holds .build-lock. If it was interrupted, remove that empty folder and retry.');
    throw error;
  }
  try {
    const { catalogue, snapshot } = await compileCatalogue(flags);
    const stage = await mkdtemp(join(root, '.build-stage-'));
    const output = join(stage, 'public');
    const previous = join(stage, 'previous');
    const dist = join(root, 'dist');
    let keepBackup = false;
    try {
      await mkdir(output);
      for (const entry of ['index.html', 'assets', 'artwork-sources.json', '.nojekyll', 'LICENSE']) {
        await cp(join(root, entry), join(output, entry), { recursive: true });
      }
      const payload = JSON.stringify(catalogue);
      await writeFile(join(output, 'catalogue.json'), payload);
      if (flags.has('--write-snapshot')) {
        await writeFile(join(stage, 'snapshot.json'), JSON.stringify(snapshot, null, 2) + '\n');
        await rename(join(stage, 'snapshot.json'), join(root, 'data/snapshot.json'));
      }
      const ephemeralRefresh = flags.size > 0 && !flags.has('--write-snapshot');
      if (!ephemeralRefresh) {
        await writeFile(join(stage, 'catalogue.json'), payload);
        await rename(join(stage, 'catalogue.json'), join(root, 'catalogue.json'));
      }
      try {
        await rename(dist, previous);
        keepBackup = true;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      try {
        await rename(output, dist);
      } catch (error) {
        if (keepBackup) {
          await rename(previous, dist);
          keepBackup = false;
        }
        throw error;
      }
      keepBackup = false;
      console.log(`Built ${catalogue.games.length} games in dist/.`);
    } finally {
      if (keepBackup) console.error(`Prior build retained at ${previous}`);
      else await rm(stage, { recursive: true, force: true });
    }
  } finally {
    await rm(lock, { recursive: true });
  }
}

build().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
