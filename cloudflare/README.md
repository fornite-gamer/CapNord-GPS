# CapNord GPS — serveur gratuit Cloudflare

Choix retenu pour les signalements communautaires : **Cloudflare Workers + D1**.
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
ses tables au premier appel; aucune commande SQL n'est nécessaire pour
Le responsable. Le fichier `migrations/0001_init.sql` documente le même schéma.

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

- `GET /health`
- `GET /v1/reports?lat=...&lon=...&radius_m=25000&limit=200`
  avec en-tête `X-CapNord-Device`.
- `POST /v1/reports` : `{type, lat, lon, description, deviceToken}`.
- `POST /v1/reports/:id/vote` : `{vote: "still"|"gone", deviceToken}`.
- `POST /v1/reports/:id/abuse` : `{deviceToken}`.

CORS accepte seulement `https://fornite-gamer.github.io`. Les coordonnées sont
arrondies à 5 décimales. L'identifiant d'appareil et l'IP ne sont jamais
stockés en clair : ils sont hachés avec un sel aléatoire gardé dans D1.
Limites : 6 créations/heure, 60 votes/heure, 20 abus/heure par
appareil+IP hachés. Doublons du même type fusionnés à 250 m. Trois abus
distincts cachent l'alerte en attente de modération. Nettoyage quotidien par
Cron Trigger : anti-spam après 7 jours, alertes expirées depuis 30 jours,
journal après 90 jours.

## Tests locaux

```bash
cd cloudflare
node --test test/worker.test.mjs
```

Les tests utilisent un faux D1 SQLite en mémoire : CORS, création, fusion,
liste géo, abus, validation, anti-spam et retrait par votes.


## Version 5 du Worker

- Blocage anonyme d’un signaleur : `POST /v1/reports/:id/block`, empreintes hachées seulement, liste filtrée pour le bloqueur, nettoyage après 365 jours.
- Migration douce de la contrainte anti-spam pour l’action `block`.
