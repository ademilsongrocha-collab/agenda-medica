// Ajustes no projeto Android gerado pelo Capacitor: permissões, ícone da notificação e número da versão.
const fs = require('fs'), path = require('path');
const app = path.join(__dirname, '..', 'android', 'app');

// 1) Permissões: alarme exato (o remédio toca na hora certa, mesmo com a tela bloqueada) e vibração
const manifestPath = path.join(app, 'src', 'main', 'AndroidManifest.xml');
let manifest = fs.readFileSync(manifestPath, 'utf8');
for (const p of ['android.permission.USE_EXACT_ALARM', 'android.permission.SCHEDULE_EXACT_ALARM', 'android.permission.VIBRATE', 'android.permission.POST_NOTIFICATIONS', 'android.permission.RECORD_AUDIO'])
  if (!manifest.includes(p)) manifest = manifest.replace('</manifest>', `    <uses-permission android:name="${p}" />\n</manifest>`);
fs.writeFileSync(manifestPath, manifest);

// 2) Ícone pequeno (branco) da notificação: um coração
const drawable = path.join(app, 'src', 'main', 'res', 'drawable');
fs.mkdirSync(drawable, { recursive: true });
fs.writeFileSync(path.join(drawable, 'ic_stat_icon.xml'), `<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="24dp" android:height="24dp" android:viewportWidth="24" android:viewportHeight="24">
  <path android:fillColor="#FFFFFFFF" android:pathData="M12,21.35l-1.45,-1.32C5.4,15.36 2,12.28 2,8.5 2,5.42 4.42,3 7.5,3c1.74,0 3.41,0.81 4.5,2.09C13.09,3.81 14.76,3 16.5,3 19.58,3 22,5.42 22,8.5c0,3.78 -3.4,6.86 -8.55,11.54L12,21.35z"/>
</vector>
`);

// 3) Versão: cada build do GitHub ganha um número maior (necessário para atualizar o app instalado)
const gradlePath = path.join(app, 'build.gradle');
let gradle = fs.readFileSync(gradlePath, 'utf8');
const build = parseInt(process.env.GITHUB_RUN_NUMBER || '1', 10);
gradle = gradle.replace(/versionCode\s+\d+/, `versionCode ${200 + build}`).replace(/versionName\s+"[^"]*"/, `versionName "1.${build}"`);
// Só processadores de celular (ARM): deixa o APK bem menor (tira os de emulador x86)
if (!gradle.includes('abiFilters')) gradle = gradle.replace(/defaultConfig\s*\{/, `defaultConfig {\n        ndk { abiFilters 'arm64-v8a', 'armeabi-v7a' }`);
fs.writeFileSync(gradlePath, gradle);
console.log(`✅ Android ajustado (versão 1.${build})`);
