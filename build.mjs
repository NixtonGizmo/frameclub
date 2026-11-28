import {copyFile, mkdir, readFile, writeFile} from 'node:fs/promises';

const files = {'/':['index.html','text/html'], '/style.css':['style.css','text/css'],
  '/app.js':['app.js','text/javascript'], '/mountains.jpg':['mountains.jpg','image/jpeg']};
const assets = Object.fromEntries(await Promise.all(Object.entries(files).map(async ([path, [file, mime]]) => [
  path, [mime, await readFile('public/' + file, mime === 'image/jpeg' ? 'base64' : 'utf8')]
])));
const worker = await readFile('worker.mjs', 'utf8');
const api = await readFile('room-api.mjs', 'utf8');
await mkdir('dist/server', {recursive:true});
await mkdir('dist/.openai', {recursive:true});
await copyFile('.openai/hosting.json', 'dist/.openai/hosting.json');
const imports = "import {roomAPI} from './room-api.mjs';\nimport assets from './assets.mjs';";
await writeFile('dist/server/index.js', worker.replace(imports,
  api + '\nconst assets = ' + JSON.stringify(assets) + ';'));
