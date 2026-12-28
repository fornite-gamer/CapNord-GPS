# CapNord GPS — Android / Bubblewrap / TWA

Préparation seulement : aucun AAB n’est construit, aucun compte Google Play
n’est créé et rien n’est soumis.

## Choix proposés, à confirmer avant le premier téléversement

- Nom : **CapNord GPS**
- Package Android proposé : `app.capnordgps.twa`
  - Permanent après publication. Le confirmer avant de créer la fiche.
  - Il ne dépend pas du nom du dépôt GitHub.
- Version Android initiale : `1.0.0`, `versionCode 1`
- Orientation : portrait
- Notifications : désactivées
- Play Billing : désactivé (aucun achat dans l’application)
- Délégation de géolocalisation : activée, pour que la permission Android
  précise serve à la PWA dans la Trusted Web Activity.
- Clé d’upload attendue **hors du dépôt** :
  `../capnord-upload.keystore`, alias `capnord`.
  Ne jamais publier le keystore ni ses mots de passe dans GitHub ou le chat.

## Blocage domaine / assetlinks — important

L’application actuelle est sous un chemin GitHub Pages :

`https://fornite-gamer.github.io/CapNord-GPS/`

Pour une TWA plein écran, Digital Asset Links doit répondre à la **racine de
l’hôte**, sans redirection :

`https://fornite-gamer.github.io/.well-known/assetlinks.json`

Le dépôt `CapNord-GPS` ne contrôle que `/CapNord-GPS/`. Il ne peut donc pas
publier ce fichier racine. `android/assetlinks.modele.json` est seulement un
modèle; il ne doit pas être copié sous `/CapNord-GPS/.well-known/` en pensant
que cela suffira.

Solutions, par ordre de préférence :

1. **Domaine séparé CapNord** (recommandé pour une vraie application) :
   héberger la PWA à la racine du domaine ou d’un sous-domaine, mettre à jour
   `host`, `startUrl`, `fullScopeUrl`, `webManifestUrl`, les icônes et le CORS
   du Worker, puis publier `/.well-known/assetlinks.json`.
2. Dépôt GitHub Pages racine `fornite-gamer.github.io` : publier l’assetlinks
   à sa racine. Cela mélange techniquement l’hôte avec le compte des sites de
   jeux et doit être décidé explicitement.
3. Sans assetlinks racine : l’application Android retombe en Custom Tab avec
   interface navigateur; ce n’est pas l’expérience plein écran visée.

Le fichier final doit contenir le package et **deux empreintes SHA-256** :
la clé d’upload locale et la clé **Play App Signing** affichée dans Play
Console après création de l’application. Sans la deuxième, la version
installée depuis Google Play peut afficher la barre du navigateur.

## Blocage icônes PNG publiques

Bubblewrap exige une icône PNG publique d’au moins 512×512. Les fichiers
locaux existent :

- `icons/icon-192.png`
- `icons/icon-512.png`
- `icons/icon-maskable-512.png`

Mais la publication GitHub par snapshot texte ne transporte pas les binaires.
Le manifeste public contient donc des PNG en data URI et `icons/icon.svg`;
les URL prévues dans `twa-manifest.json` :

- `https://fornite-gamer.github.io/CapNord-GPS/icons/icon-512.png`
- `https://fornite-gamer.github.io/CapNord-GPS/icons/icon-maskable-512.png`

ne sont pas encore de vrais fichiers PNG publics. Avant Bubblewrap, publier
ces PNG par un moyen qui conserve les binaires, ou les héberger sur le domaine
CapNord. Vérifier ensuite le type `image/png`, les dimensions et l’absence de
redirection.

## État du build local vérifié le 2026-12-27

Présent :

- Node.js 24.22.1
- npm / npx

Absent :

- Java / javac / keytool
- Android SDK / sdkmanager / adb
- Gradle
- Bubblewrap CLI
- `JAVA_HOME`, `ANDROID_HOME`, `ANDROID_SDK_ROOT`

Aucune installation lourde n’a été faite. Bubblewrap peut télécharger un JDK
et des outils Android dans son dossier, mais cela doit être autorisé et fait
dans un environnement de build préparé. Une nouvelle application téléphone
soumise après le 31 août 2026 doit cibler Android 16 / API 36; utiliser une
version Bubblewrap récente qui cible API 36 et vérifier le `targetSdkVersion`
généré avant téléversement.

## Séquence de build future

1. Confirmer package, domaine racine et icônes PNG publiques.
2. Installer JDK compatible, Android SDK et Bubblewrap dans l’environnement
   de build choisi; ne pas mettre de secret dans le dépôt.
3. Copier `android/twa-manifest.json` dans un dossier de build séparé.
4. Générer le projet avec Bubblewrap à partir du manifeste public, en gardant
   les valeurs ci-dessus et la géolocalisation activée.
5. Créer la clé d’upload hors dépôt, sauvegarder keystore et mots de passe
   dans un coffre sûr. Ne jamais les envoyer dans le chat.
6. Construire l’AAB signé, tester l’APK/AAB sur un vrai téléphone :
   plein écran sans barre navigateur, position précise au premier plan,
   voix, alertes, blocage, liens légaux et retour Android.
7. Dans le **même compte Play Console déjà commencé**, créer l’application
   CapNord GPS, téléverser l’AAB en test interne, activer Play App Signing,
   récupérer l’empreinte Play, publier l’assetlinks final à la racine du
   domaine, puis retester depuis Google Play.
8. Compléter fiche, Sécurité des données, classification, test fermé et
   demande de production selon `../google-play/preparation.md`.

## Limites TWA à tester

- La PWA reste dépendante de Chrome/TWA, d’Internet et des services OSM.
- Aucune position arrière-plan, aucun service de navigation natif en arrière-plan.
- Si Android ou Chrome suspend la page, GPS et voix peuvent s’arrêter.
- La synthèse vocale dépend des voix installées sur le téléphone.
- Les cartes du monde hors ligne ne sont pas incluses.
