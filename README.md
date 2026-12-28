# CapNord GPS — phase 1 réelle

Application GPS installable (PWA), bleu / noir / rouge, **8 langues** :
français (défaut), anglais, espagnol, portugais, allemand, italien, néerlandais, chinois.
Langue du téléphone détectée au premier passage, choix sauvegardé sur l'appareil.

## Ce qui est réel dans cette version

- **Carte internationale réelle** OpenStreetMap (Leaflet) : noms de rues et d'autoroutes,
  zoom, recentrage, position du téléphone avec permission explicite, précision,
  vitesse et cap quand l'appareil les fournit.
- **Recherche d'adresse/lieu internationale robuste (version 3)** : suggestions dès
  3 caractères via Photon (Komoot, données OpenStreetMap), debounce 350 ms,
  normalisation des accents et abréviations (rue/boul./av./St/Dr…). Si Photon ne
  trouve rien ou ne confirme pas le numéro civique, repli automatique limité vers
  Nominatim structuré, puis rue + ville sans numéro (résultat marqué approximatif).
  Choisir un résultat remplace la destination et invalide l'ancien itinéraire.
  Biais de proximité seulement si
  la position est déjà activée, arrondie à ~1 km. Toucher la carte choisit une
  destination et retrouve le nom de la rue (reverse geocoding).
- **Itinéraires réels** voiture / vélo / à pied via OSRM (serveurs FOSSGIS
  `routing.openstreetmap.de`) : alternatives quand disponibles, distance, durée,
  heure d'arrivée estimée, étapes avec noms de rues/autoroutes, numéros (ref),
  sorties et directions. Boutons **Démarrer / Arrêter**, suivi de position,
  recalcul automatique si on s'éloigne du tracé (> ~90 m).
- **Voix de guidage** dans la langue choisie (`speechSynthesis` du téléphone) :
  annonces des virages, bouton écouter, interrupteur couper/activer.
  La qualité de la voix dépend du téléphone.
- **Lieux réels autour** via Overpass (OpenStreetMap) : police, hôpital, pharmacie,
  essence, recharge, restaurant, café, hôtel, banque, école, stationnement,
  transport, parc. Ce sont les lieux cartographiés dans OpenStreetMap, pas un flux en direct.
- **Favoris et historique** sauvegardés localement sur l'appareil.
- **Partage de position** : lien ponctuel avec coordonnées, seulement après consentement
  explicite, avec bouton arrêter. **Ce n'est pas un suivi en temps réel** (pas de serveur).
- **Livraison** : liste d'arrêts locale, ordre manuel (monter/descendre), marquer livré,
  optimisation simple (plus proche voisin), itinéraire de tournée réel via OSRM.
- **Sentiers** : enregistrement de trace GPS locale, distance, export **GPX**.
- **Installable et mise à jour fiable** : manifeste + service worker + icônes,
  version visible en bas de page, bouton de vérification, bannière de mise à jour,
  assets versionnés et réseau d'abord pour le code de l'app. Hors ligne, la coquille
  s'ouvre; la carte, la recherche et les itinéraires demandent Internet
  (pas de cartes du monde hors ligne promises).
- **Signalements communautaires (version 4)** : onglet **Alertes** et bouton ⚠️
  sur la carte; 8 gros boutons rapides — chantier, police, accident, fermeture,
  trafic, danger, véhicule arrêté, météo. Le point (position ou centre de la
  carte) n'est envoyé qu'après consentement explicite; description courte
  optionnelle. Expiration automatique selon le type (police/trafic 45 min,
  véhicule arrêté 1 h, accident 2 h, météo 3 h, danger 4 h, fermeture 24 h,
  chantier 7 jours; prolongation bornée par confirmations). Carte et liste
  près de moi / sur mon trajet (≤ 500 m du tracé) / carte visible,
  confirmations **encore là / plus là**, signalement d'abus et alerte vocale
  à proximité pendant la navigation. **Tant que Supabase n'est pas configuré,
  l'app affiche « partage pas encore activé » et les signalements restent
  privés sur l'appareil.**

## Ce qui n'est PAS branché (jamais inventé)

- **Trafic officiel, chantiers officiels et police officielle en direct** : aucune
  source officielle gratuite et mondiale n'est branchée. Les alertes sont
  communautaires et non officielles. Pistes futures : données ouvertes du
  Québec/Canada (511), TomTom/HERE/Google (payants).
- **Partage communautaire entre automobilistes** : code et SQL prêts, mais pas
  encore activés tant que le projet Supabase séparé **CapNord-GPS** n'est pas
  créé, que `supabase/signalements.sql` n'est pas exécuté et que l'URL publique
  + clé publishable ne sont pas mises dans `js/config.js`.
- **Suivi de personnes en temps réel** : demande un serveur (comptes, consentement,
  révocation). Phase suivante possible avec Supabase, séparé des autres projets.
- **Cartes hors ligne par région** : possible plus tard (tuiles vectorielles / PMTiles).

## Services publics utilisés, limites et coûts

| Service | Usage | Limites à respecter | Coût |
|---|---|---|---|
| Tuiles OpenStreetMap | Fond de carte | Politique d'usage OSM : pas de téléchargement massif, attribution obligatoire (affichée) | Gratuit |
| Photon (Komoot) | Suggestions d'adresses pendant la frappe | Service public à usage raisonnable, debounce 350 ms, cache de session | Gratuit |
| Nominatim | Repli structuré si Photon échoue + nom de rue | Max ~1 requête/seconde, replis limités et annulés si la frappe change | Gratuit |
| OSRM FOSSGIS | Itinéraires auto/vélo/piéton | Serveur communautaire, usage raisonnable, pas de garantie | Gratuit |
| Overpass | Lieux autour | Requêtes limitées (rayon 3 km, 200 résultats max) | Gratuit |
| Leaflet (cdnjs) | Bibliothèque carte | — | Gratuit |
| Supabase (à activer) | Signalements communautaires partagés | RPC bornées, anti-spam, expiration; projet séparé CapNord-GPS | Gratuit au départ selon limites du plan |

Si l'application devient populaire, il faudra héberger ses propres tuiles/recherche
ou passer à un fournisseur payant (ex. MapTiler, Stadia, TomTom) pour respecter les
politiques d'usage. Aucun compte automobiliste et aucun paiement. La seule clé
dans le navigateur sera la clé **publishable** Supabase; jamais la clé
secret/service_role.

## Confidentialité

- Aucune position, adresse ou identité codée dans l'application.
- La position reste sur l'appareil, sauf les demandes nécessaires : recherche
  (texte cherché; position arrondie à ~1 km seulement si déjà activée, pour trier les résultats proches), itinéraire (départ/arrivée), lieux (centre de la zone).
  Aucune position envoyée « au cas où ».
- Favoris, historique, arrêts et trace : stockage local du navigateur.
- Signalements avant activation Supabase : stockage local privé seulement.
  Après activation : seulement le point choisi, le type, la description
  optionnelle et les confirmations sont partagés; aucun courriel, aucun suivi
  continu. Le centre utilisé pour chercher les alertes autour n'est pas
  enregistré dans les tables CapNord. Un identifiant d'appareil et l'IP sont
  hachés côté serveur pour anti-spam/votes, pas affichés publiquement.
- Le lien de partage contient les coordonnées dans l'adresse : ne l'envoie qu'aux
  personnes de confiance. Arrêter le partage ne retire pas un lien déjà envoyé.

## Activer les signalements partagés (Supabase séparé)

Ne pas réutiliser les projets Fortnite/GTA ni Envies secrètes.

1. Dans Supabase, créer un nouveau projet nommé **CapNord-GPS**; garder le mot
   de passe de base de données privé, ne jamais l'envoyer dans le clavardage.
2. Ouvrir **SQL Editor > New query**, coller tout
   `supabase/signalements.sql`, puis **Run**. Résultat attendu :
   **CapNord GPS signalements prets**.
3. Dans **Project Settings > API Keys** (ou **Connect**), copier seulement le
   **Project URL** et la clé **publishable** (`sb_publishable_...`). Ne jamais
   copier/envoyer la clé secret/service_role ni le mot de passe.
4. Mettre ces deux valeurs publiques dans `js/config.js`
   (`supabaseUrl`, `supabasePublishableKey`), publier, puis vérifier que
   l'onglet Alertes affiche « Partage communautaire actif ».
5. Tester avec deux appareils/navigateurs : créer un signalement sur l'un,
   actualiser l'autre, confirmer encore là/plus là et signaler un abus de test.

Le SQL crée les tables avec RLS, aucune lecture directe navigateur, des RPC
`security definer` bornées, anti-spam (6 créations/heure par appareil+IP
hachés, 60 votes/heure, 20 abus/heure), fusion des doublons du même type à
moins de 250 m, expiration par type, retrait après votes « plus là », masquage
en attente de modération après 3 abus distincts, rôles d'équipe et journal de
modération. Les fonctions admin exigent un compte Supabase Auth inscrit dans
`capnord_team_roles`; aucune interface admin publique n'est exposée dans l'app.

## Essayer tout de suite (local)

```bash
cd ~/workspace/capnord-gps/site
python3 -m http.server 8765
# ouvrir http://localhost:8765
```

La géolocalisation demande HTTPS ou `localhost`. Sur le téléphone, il faut la
version publiée en HTTPS pour installer l'application et utiliser le GPS.

## Publication

Dépôt GitHub séparé : `fornite-gamer/CapNord-GPS`, branche `main`.
Adresse GitHub Pages prévue : https://fornite-gamer.github.io/CapNord-GPS/

Pour activer l’adresse : dépôt GitHub > **Settings** > **Pages** >
**Deploy from a branch** > branche **main**, dossier **/(root)** > **Save**.

Tester ensuite sur le téléphone : ouvrir le lien dans Chrome, **Installer
l'application**, autoriser la position, chercher une adresse, calculer un
itinéraire, démarrer.

Note icônes : la publication texte ne transporte pas les PNG binaires. Les
icônes PNG 192/512/maskable sont donc intégrées en data URI dans
`manifest.webmanifest` (et l’icône Apple dans `index.html`), plus
`icons/icon.svg`. Les fichiers PNG sources restent dans le dossier local
`icons/` mais ne sont pas publiés comme fichiers séparés.

## Fichiers

- `index.html` — structure, 4 modes
- `css/app.css` — bleu/noir/rouge, mobile d'abord
- `js/app.js` — carte, recherche, itinéraires, voix, lieux, alertes, partage, livraison, sentiers
- `js/config.js` — URL publique + clé publishable Supabase (vides avant activation)
- `js/i18n.js` — 8 langues, mêmes clés partout
- `supabase/signalements.sql` — backend partagé séparé, RLS/RPC/anti-spam/modération
- `manifest.webmanifest`, `service-worker.js`, `icons/` — installation PWA
