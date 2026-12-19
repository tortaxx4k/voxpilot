# VoxPilot

VoxPilot est une application légère de traitement vocal en local. Choisissez un micro, un profil vocal, puis une sortie audio. Sur ordinateur, cette sortie peut être un câble audio virtuel que vous choisissez ensuite comme micro dans votre application de chat ou d’enregistrement.

L’interface React et Web Audio s’exécute dans Tauri 2. Les versions natives utilisent la WebView du système plutôt que d’embarquer Chromium. Le signal vocal est traité sur l’appareil et n’est pas envoyé sur Internet.

## Fonctions

- Sélection du micro et de la sortie audio
- Quatre profils en direct : Pilote, Naturel, Radio et Robot
- Forme d’onde et vu-mètre en temps réel
- Réglage du niveau de sortie
- Guide de connexion pour Windows, macOS, Linux et Android
- Installeurs desktop pour Windows, macOS et Linux, et APK Android arm64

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

## Routage audio virtuel

VoxPilot transforme le signal du micro, mais n’installe ni ne crée de pilote audio système. Installez séparément un périphérique audio virtuel, choisissez sa sortie de lecture dans VoxPilot, puis sélectionnez son entrée/moniteur dans l’application qui doit recevoir la voix.

| Plateforme | Périphérique virtuel | Sortie VoxPilot | Entrée de l’application |
| --- | --- | --- | --- |
| Windows | [VB-CABLE](https://vb-audio.com/Cable/) | CABLE Input | CABLE Output |
| macOS | [BlackHole](https://existential.audio/blackhole/) | BlackHole 2ch | BlackHole 2ch |
| Linux | Boucle PipeWire/PulseAudio | Sink virtuel | Sa source/son moniteur |
| Android | Sortie audio système | Haut-parleur ou casque | Non disponible |

Android permet à VoxPilot de capter, traiter et écouter la voix localement. Le système n’autorise pas une application ordinaire à exposer sa sortie comme entrée micro des autres applications.

## Builds et releases

GitHub Actions compile les installeurs Windows, macOS et Linux ainsi qu’un APK arm64 à chaque push, pull request et lancement manuel. Un tag de version comme `v0.2.0` lance tous les builds et publie automatiquement une GitHub Release avec les installeurs.

```sh
git tag v0.2.0
git push origin v0.2.0
```

L’APK Android debug est optimisé et signé avec la clé de debug Android pour une installation manuelle, pas pour le Play Store. Les installeurs Windows et macOS ne sont pas signés; leur signature et leur notarisation pourront être ajoutées avec des certificats et des secrets GitHub.
