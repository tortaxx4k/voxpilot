import { readFile, writeFile } from 'node:fs/promises'

const manifestPath = 'src-tauri/gen/android/app/src/main/AndroidManifest.xml'
const microphonePermission = '<uses-permission android:name="android.permission.RECORD_AUDIO" />'
const manifest = await readFile(manifestPath, 'utf8')

if (manifest.includes(microphonePermission)) {
  process.exit(0)
}

if (!manifest.includes('<application')) {
  throw new Error(`Impossible de trouver le bloc <application dans ${manifestPath}`)
}

await writeFile(
  manifestPath,
  manifest.replace('<application', `    ${microphonePermission}\n    <application`),
)
