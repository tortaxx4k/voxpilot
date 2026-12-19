import { cp, mkdir, readdir } from 'node:fs/promises'
import { basename, join, relative, sep } from 'node:path'

const [sourceDirectory, outputDirectory] = process.argv.slice(2)

if (!sourceDirectory || !outputDirectory) {
  throw new Error('Usage: node scripts/collect-release-assets.mjs <artifacts> <release-assets>')
}

const packageExtensions = new Set(['.msi', '.exe', '.dmg', '.appimage', '.deb', '.rpm', '.apk'])
const collected = []

async function visit(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      await visit(path)
    } else {
      const extension = entry.name.slice(entry.name.lastIndexOf('.')).toLowerCase()
      const isBundlerHelper = extension === '.appimage' && /linuxdeploy/i.test(entry.name)
      if (packageExtensions.has(extension) && !isBundlerHelper) collected.push(path)
    }
  }
}

await visit(sourceDirectory)

if (collected.length === 0) {
  throw new Error(`Aucun installeur compatible trouvé dans ${sourceDirectory}`)
}

await mkdir(outputDirectory, { recursive: true })

for (const file of collected) {
  const artifactName = relative(sourceDirectory, file).split(sep)[0]
  await cp(file, join(outputDirectory, `${artifactName}-${basename(file)}`))
}

console.log(`Collected ${collected.length} release packages`)
