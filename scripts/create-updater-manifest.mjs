import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const [assetDirectory, outputFile, tag] = process.argv.slice(2)
const repository = 'tortaxx4k/voxpilot'

if (!assetDirectory || !outputFile || !tag) {
  throw new Error(
    'Usage: node scripts/create-updater-manifest.mjs <assets> <output> <release-tag>',
  )
}

const files = await readdir(assetDirectory)
const platforms = {}

for (const signatureFile of files.filter((file) => file.endsWith('.sig'))) {
  const asset = signatureFile.slice(0, -'.sig'.length)
  if (!files.includes(asset)) {
    throw new Error(`Missing update package for signature ${signatureFile}`)
  }

  const isWindows = asset.startsWith('voxpilot-windows-')
  const isMac = asset.startsWith('voxpilot-macos-')
  if (!isWindows && !isMac) continue

  const architecture = isWindows
    ? 'x86_64'
    : asset.startsWith('voxpilot-macos-ARM64-')
      ? 'aarch64'
      : asset.startsWith('voxpilot-macos-X64-')
        ? 'x86_64'
        : null
  if (!architecture) {
    throw new Error(`Cannot determine the macOS architecture for ${asset}`)
  }

  const baseTarget = `${isWindows ? 'windows' : 'darwin'}-${architecture}`
  const targets = isWindows
    ? asset.endsWith('.exe')
      ? [`${baseTarget}-nsis`, baseTarget]
      : asset.endsWith('.msi')
        ? [`${baseTarget}-msi`]
        : []
    : [`${baseTarget}-app`, baseTarget]
  if (targets.length === 0) continue

  const url = `https://github.com/${repository}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(asset)}`
  const signature = (await readFile(join(assetDirectory, signatureFile), 'utf8')).trim()
  for (const target of targets) {
    platforms[target] = { url, signature }
  }
}

if (Object.keys(platforms).length === 0) {
  throw new Error('No signed Windows or macOS update artifacts found')
}

await writeFile(
  outputFile,
  `${JSON.stringify({ version: tag.replace(/^v/, ''), platforms }, null, 2)}\n`,
)
