import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function writeDeploymentMetadata({
  root = process.cwd(),
  env = process.env,
  log = console.log,
} = {}) {
  const publicDirectory = path.join(root, 'public');
  const destination = path.join(publicDirectory, 'deployment.json');
  const temporary = `${destination}.tmp`;
  const packageJson = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));

  // Both hosts supply immutable deployed commit metadata, documented at
  // https://render.com/docs/environment-variables. Retain generic CI fallbacks
  // but do not fall back to a different source if the authoritative value is invalid.
  const revision =
    env.RAILWAY_GIT_COMMIT_SHA || env.RENDER_GIT_COMMIT || env.GIT_COMMIT_SHA || env.SOURCE_COMMIT;
  const metadata = {
    commit:
      typeof revision === 'string' && revision.length === 40 && /^[0-9a-f]{40}$/.test(revision)
        ? revision
        : 'unknown',
    branch: env.RAILWAY_GIT_BRANCH || env.RENDER_GIT_BRANCH || env.GIT_BRANCH || 'unknown',
    version: packageJson.version,
    environment: env.RAILWAY_ENVIRONMENT_NAME || env.NODE_ENV || 'development',
    generatedAt: new Date().toISOString(),
  };

  await mkdir(publicDirectory, { recursive: true });
  await writeFile(temporary, `${JSON.stringify(metadata, null, 2)}\n`, 'utf8');
  await rename(temporary, destination);

  log(`[deployment-metadata] version=${metadata.version} commit=${metadata.commit}`);

  return metadata;
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
if (import.meta.url === invokedPath) {
  await writeDeploymentMetadata();
}
