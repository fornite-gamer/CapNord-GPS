# CapNord GPS — serveur gratuit Cloudflare

Choix retenu pour les signalements communautaires, le partage de position
en direct temporaire et les prix de carburant communautaires :
**Cloudflare Workers + D1**.
Le Worker applique côté serveur la validation, l'anti-spam, la fusion des
doublons, les votes, le masquage après abus et l'expiration. Aucun compte
automobiliste et aucun secret dans l'application.

## Limites gratuites vérifiées le 2026-12-27

- Workers Free : 100 000 requêtes/jour, 10 ms de CPU par requête.
- D1 Free : 5 millions de lignes lues/jour, 100 000 lignes écrites/jour,
  5 Go de stockage total, 10 bases, 500 Mo par base.
- Si une limite gratuite est dépassée, les requêtes peuvent échouer jusqu'au
  lendemain (UTC); l'app garde alors les signalements locaux privés.
- Sources officielles :
  - https://developers.cloudflare.com/d1/platform/pricing
  - https://developers.cloudflare.com/workers/wrangler/configuration/
  - https://developers.cloudflare.com/workers/ci-cd/builds/

## Pourquoi pas Firebase ou Appwrite ici

- Firebase Firestore Spark est gratuit (50 000 lectures et 20 000 écritures
  par jour, 1 Gio), mais Cloud Functions exige le plan Blaze avec facturation.
  Sans fonction serveur, l'anti-spam, la fusion géo, les votes et la
  modération anonymes seraient beaucoup plus fragiles.
  Source : https://firebase.google.com/pricing
- Appwrite Cloud Free offre 5 Go de bande passante, 2 Go de stockage et
  750 000 exécutions, mais demande de configurer base/collections/permissions/
  fonction et les projets gratuits se mettent en pause après une semaine
  d'inactivité.
  Source : https://appwrite.io/blog/post/introducing-appwrite-cloud-start-plan

## Déploiement par le responsable, un écran à la fois

Ne payer rien. Si Cloudflare demande une carte ou un plan payant, arrêter et
envoyer une capture sans informations personnelles.

1. Ouvrir https://dash.cloudflare.com/sign-up et créer le compte gratuit.
   Vérifier le courriel si Cloudflare le demande.
2. Dans Cloudflare, ouvrir **Workers & Pages**.
3. Toucher **Create application**.
4. Choisir **GitHub** / **Import a repository** (le libellé peut varier).
5. Autoriser Cloudflare sur GitHub, seulement pour le dépôt **CapNord-GPS**
   si GitHub offre ce choix.
6. Sélectionner le dépôt **fornite-gamer/CapNord-GPS**, branche **main**.
7. Nom du Worker : **capnord-gps-alertes**.
8. **Root directory** : `cloudflare`
9. **Build command** : laisser vide.
10. **Deploy command** : `npx wrangler deploy`
11. Toucher **Save and Deploy** et attendre le succès.
12. Ouvrir l'adresse `workers.dev` affichée, ajouter `/health` à la fin.
    Résultat attendu : `{"ok":true,...}`.
13. Envoyer à Hana seulement cette adresse publique complète du Worker,
    par exemple `https://capnord-gps-alertes.<sous-domaine>.workers.dev`.
    Ne jamais envoyer mot de passe, jeton API Cloudflare ou code de
    vérification.

Wrangler provisionne automatiquement la base D1 `capnord-gps-alertes` parce
que `wrangler.toml` déclare le binding `DB` sans `database_id`. Le Worker crée
ses tables au premier appel et migre en douceur les anciennes bases; aucune
commande SQL n'est nécessaire pour le responsable. Les fichiers
`migrations/0001_init.sql` à `migrations/0004_live_share_fuel.sql`
documentent le même schéma.

## Activation dans l'app

Mettre l'adresse publique reçue dans `../js/config.js` :

```js
window.CAPNORD_CONFIG = {
  reportsApiUrl: "https://capnord-gps-alertes.beaulieuroger98.workers.dev"
};
```

Fait le 2026-12-27 : Version 7 publiée avec cette adresse; Version 8 ajoute le retrait immédiat par le créateur; Version 9 sépare les limites création/vote/abus/retrait, laisse la lecture sans compteur anti-spam et recentre « Près de moi » sur la position ou la dernière position approximative locale. Rouvrir
CapNord GPS et vérifier **Partage communautaire actif** dans Alertes. Tester ensuite avec
deux appareils/navigateurs : création, actualisation, encore là/plus là,
abus, expiration.

## API

- `GET /health` : `{ok, service, version: 6}`.
- `GET /v1/reports?lat=...&lon=...&radius_m=25000&limit=200`
  avec en-tête `X-CapNord-Device`.
- `POST /v1/reports` : `{type, lat, lon, description, deviceToken, ownerToken?}`.
- `POST /v1/reports/:id/vote` : `{vote: "still"|"gone", deviceToken, ownerToken?}`.
- `POST /v1/reports/:id/delete` : `{deviceToken, ownerToken?}` (créateur seulement).
- `POST /v1/reports/:id/abuse` : `{deviceToken}`.
- `POST /v1/reports/:id/block` : `{deviceToken}`.

### Partage de position en direct (temporaire, consenti)

- `POST /v1/live-share` :
  `{deviceToken, ownerToken, lat, lon, accuracy?, heading?, speed?, label?, durationMinutes}`
  (`durationMinutes` entier 15–480, défaut 60 ; `speed` en m/s, `heading` en
  degrés, `accuracy` en mètres ; `label` nettoyé, 40 caractères max, sans
  lien/courriel/téléphone). Réponse `201 {session:{id, code, label, lat, lon,
  accuracy, heading, speed, status, created_at, updated_at, expires_at}}` :
  `id` est le lien secret aléatoire (48 hex), `code` le code court à dicter
  (`XXXX-XXXX`, sans I/L/O/0/1).
- `POST /v1/live-share/:id/update` : `{deviceToken, ownerToken, lat, lon,
  accuracy?, heading?, speed?, label?}`. Propriétaire seulement (403 sinon).
  Écrase la position précédente — aucun historique — et ne prolonge pas la
  durée. Champ télémétrie absent = inchangé, `null` = effacé.
- `GET /v1/live-share/:id` et `GET /v1/live-share/code/:code` (code accepté
  avec ou sans tiret, casse libre) : lecture seule sans compte, même
  `{session}` sans le `code`. Session arrêtée/expirée : `410
  {error:"live_share_ended", session:{id, status, expires_at, ended_at}}`
  sans position ; inconnue : `404 live_share_not_found`.
- `POST /v1/live-share/:id/stop` : `{deviceToken, ownerToken}`. Révocation
  immédiate et effacement de la position stockée (idempotent si déjà arrêtée).

Seul le hachage salé du `ownerToken` est conservé. À l'arrêt ou à
l'expiration, la position est effacée de la base ; la trace « terminée »
(410) est gardée 7 jours puis supprimée par le nettoyage quotidien.

### Prix de carburant / recharge communautaires

- `POST /v1/fuel-prices` : `{deviceToken, placeKey, name, description?, lat,
  lon, fuelType, price, currency, unit}`. `placeKey` stable du lieu (ex.
  `node/123456`, 80 caractères max), `name`/`description` nettoyés (80 max,
  sans lien/courriel/téléphone), `fuelType` :
  `regular|premium|diesel|electric`, `unit` : `l|gal|kWh` (électricité =
  `kWh` seulement, carburants = `l|gal`), `currency` : code ISO 4217
  (normalisé en majuscules), `price` borné (> 0 ; plafond réaliste pour les
  devises à petits montants comme CAD/USD/EUR — 20/l, 30/gal, 10/kWh — et
  100 000 sinon, ex. JPY/KRW). Réponse `201 {fuelPrice, updated:false}` ;
  même appareil + même lieu/type = mise à jour de son prix (`200`,
  `updated:true`, confirmations remises à zéro si le prix change, abus
  conservés ; un prix masqué répond `409 fuel_price_hidden`). Expiration :
  7 jours après la dernière soumission du propriétaire.
- `GET /v1/fuel-prices?lat=...&lon=...&radius_m=25000&limit=100&fuelType=...`
  (`fuelType` optionnel) : `{prices:[{id, place_key, name, description, lat,
  lon, fuel_type, price, currency, unit, status, created_at, updated_at,
  expires_at, age_seconds, confirmation_count, abuse_count,
  last_confirmed_at, distance_m}]}` — dernier prix visible par lieu et type,
  trié par distance ; un prix masqué laisse réapparaître le précédent encore
  valide.
- `POST /v1/fuel-prices/:id/confirm` : `{deviceToken}`. Une confirmation par
  appareil (idempotent), jamais par le créateur du prix
  (`400 cannot_confirm_own_fuel_price`) ; ne prolonge pas l'expiration.
- `POST /v1/fuel-prices/:id/abuse` : `{deviceToken}`. Trois abus d'appareils
  distincts masquent le prix (`status:"hidden"`) et l'inscrivent au journal
  de modération. Prix inconnu/masqué/expiré : `404 fuel_price_not_found`
  pour confirm/abuse.

CORS accepte seulement `https://fornite-gamer.github.io`. Les coordonnées sont
arrondies à 5 décimales. L'identifiant d'appareil et l'IP ne sont jamais
stockés en clair : ils sont hachés avec un sel aléatoire gardé dans D1.
Limites par heure et par appareil+IP hachés : signalements 12 créations,
120 votes, 30 abus, 60 retraits, 60 blocages ; partage live 12 créations,
720 mises à jour (une / 5 s), 60 arrêts, et 60 lectures échouées par IP
hachée (anti-force-brute sur lien/code ; les lectures réussies ne comptent
pas) ; prix 30 soumissions, 120 confirmations, 30 abus. Les lectures
(listes, session live) n'ont pas de compteur anti-spam. Doublons de
signalements du même type fusionnés à 250 m. Trois abus distincts cachent
l'alerte en attente de modération. Nettoyage quotidien par Cron Trigger :
anti-spam après 7 jours, alertes expirées depuis 30 jours, journal après
90 jours, blocages après 365 jours, sessions live expirées effacées puis
supprimées après 7 jours, prix expirés (et confirmations/abus) supprimés.

## Tests locaux

```bash
cd cloudflare
node --test test/worker.test.mjs
```

Les tests utilisent un faux D1 SQLite en mémoire : CORS, création, fusion,
liste géo, abus, validation, anti-spam, retrait par votes, blocage, partage
live (création, lecture lien/code, mise à jour écrasante, arrêt, expiration,
anti-spam, migration douce depuis l'ancienne table anti-spam), prix
carburant (validation, dernier prix par lieu/type, confirmations, masquage
après 3 abus) et nettoyage des expirés.


## Version 5 du Worker

- Blocage anonyme d’un signaleur : `POST /v1/reports/:id/block`, empreintes hachées seulement, liste filtrée pour le bloqueur, nettoyage après 365 jours.
- Migration douce de la contrainte anti-spam pour l’action `block`.

## Version 6 du Worker

- Partage de position en direct temporaire et consenti (`/v1/live-share`) :
  lien secret + code court, durée 15–480 min, mise à jour écrasante sans
  historique, arrêt/expiration avec effacement de la position, jeton
  propriétaire haché (domaine séparé des signalements).
- Prix de carburant/recharge communautaires (`/v1/fuel-prices`) : validation
  prix/devise ISO/unité, expiration 7 jours, confirmations, masquage après
  3 abus distincts, dernier prix par lieu et type avec âge et distance.
- Nouvelles actions anti-spam `live_create`, `live_update`, `live_stop`,
  `live_read`, `fuel_create`, `fuel_confirm`, `fuel_abuse` ; migration douce
  de l'ancienne table anti-spam (événements préservés, aucune table existante
  touchée) dans `ensureSchema` et `migrations/0004_live_share_fuel.sql`.
- Nettoyage quotidien étendu aux sessions live et prix expirés.
  `GET /health` répond `version: 6`.
