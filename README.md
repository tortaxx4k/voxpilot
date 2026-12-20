# VoxPilot

VoxPilot est une application légère de traitement vocal en local pour Windows et macOS. Choisissez un micro, un profil vocal, puis une sortie audio.

L’interface React et Web Audio s’exécute dans Tauri 2. Les versions natives utilisent la WebView du système plutôt que d’embarquer Chromium. Le signal vocal est traité sur l’appareil et n’est pas envoyé sur Internet.

## Fonctions

- Sélection du micro et de la sortie audio
- Quatre profils en direct : Pilote, Naturel, Radio et Robot
- Forme d’onde et vu-mètre en temps réel
- Réglage du niveau de sortie
- Vérification et installation des mises à jour depuis l’application
- Builds desktop pour Windows et macOS

## Lancer l’application

Prérequis : Node.js 22, Rust stable et les dépendances de plateforme de [Tauri 2](https://v2.tauri.app/start/prerequisites/).

```sh
npm ci
npm run tauri:dev
```

Pour prévisualiser seulement l’interface web :

```sh
npm run dev
```

## Microphone virtuel

Le traitement et la sélection de sortie fonctionnent. Le pilote audio natif VoxPilot, qui rendra le signal disponible comme microphone dans les autres applications, n’est pas encore inclus.

Windows requiert un pilote audio signé par Microsoft pour créer un périphérique système. macOS exige une extension audio signée et notarisée par Apple. Les pilotes propres à VoxPilot ne sont pas encore prêts; aucun logiciel tiers ne sera nécessaire une fois intégrés.

## Builds et releases

GitHub Actions compile les versions Windows et macOS à chaque push, pull request et lancement manuel. Un tag comme `v0.3.0` lance les builds, signe les paquets d’auto-update et publie une GitHub Release avec `latest.json`.

```sh
git tag v0.3.0
git push origin v0.3.0
```

Les paquets Tauri sont signés pour l’auto-update avec le secret GitHub `TAURI_SIGNING_PRIVATE_KEY`. La signature de mise à jour est distincte de la signature Windows Authenticode et de la notarisation Apple.
