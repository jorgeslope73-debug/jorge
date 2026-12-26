import { copyFile, mkdir, readdir, unlink } from 'node:fs/promises'

const local = (path) => new URL('../' + path, import.meta.url)
const assets = await readdir(local('dist/assets/'))

await mkdir(local('assets/'), { recursive: true })
for (const name of assets) {
  await copyFile(local('dist/assets/' + name), local('assets/' + name))
}
await copyFile(local('dist/index.html'), local('index.html'))
await copyFile(local('dist/manifest.webmanifest'), local('manifest.webmanifest'))

for (const name of await readdir(local('assets/'))) {
  if (/^[\w-]+-[\w-]+\.(?:css|js)$/.test(name) && !assets.includes(name)) {
    await unlink(local('assets/' + name))
  }
}
