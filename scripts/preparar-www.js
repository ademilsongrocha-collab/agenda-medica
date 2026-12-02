// Copia os arquivos do app (os mesmos do GitHub Pages) para a pasta www/ usada pelo app Android.
const fs = require('fs'), path = require('path');
const raiz = path.join(__dirname, '..'), www = path.join(raiz, 'www');
fs.rmSync(www, { recursive: true, force: true });
fs.mkdirSync(path.join(www, 'icons'), { recursive: true });
for (const f of ['index.html', 'manifest.webmanifest']) fs.copyFileSync(path.join(raiz, f), path.join(www, f));
for (const f of fs.readdirSync(path.join(raiz, 'icons'))) fs.copyFileSync(path.join(raiz, 'icons', f), path.join(www, 'icons', f));
fs.cpSync(path.join(raiz, 'js'), path.join(www, 'js'), { recursive: true });
console.log('✅ Pasta www pronta');
