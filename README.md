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
- **Préparation Google Play (version 10)** : pages publiques confidentialité,
  conditions et suppression des données en 8 langues, liens dans l'application,
  acceptation des conditions avant signalement, blocage d'un signaleur et
  effacement des données locales. Configuration Bubblewrap/TWA, fiche
  multilingue et Sécurité des données dans `google-play/` et `android/`.
  Aucun AAB construit ni compte Play créé; bloquants domaine racine,
  icônes PNG publiques et environnement Java/Android documentés.
- **Installable et mise à jour fiable** : manifeste + service worker + icônes,
  version visible en bas de page, bouton de vérification, bannière de mise à jour,
  assets versionnés et réseau d'abord pour le code de l'app. Hors ligne, la coquille
  s'ouvre; la carte, la recherche et les itinéraires demandent Internet
  (pas de cartes du monde hors ligne promises).
- **Signalements communautaires (version 10, partage actif)** : onglet **Alertes** et bouton ⚠️
  sur la carte; 8 gros boutons rapides — chantier, police, accident, fermeture,
  trafic, danger, véhicule arrêté, météo. Le point (position ou centre de la
  carte) n'est envoyé qu'après consentement explicite; description courte
  optionnelle. Expiration automatique selon le type (police/trafic 45 min,
  véhicule arrêté 1 h, accident 2 h, météo 3 h, danger 4 h, fermeture 24 h,
  chantier 7 jours; prolongation bornée par confirmations). Carte et liste
  près de moi / sur mon trajet (≤ 500 m du tracé) / carte visible,
  confirmations **encore là / plus là**, signalement d'abus, blocage d'un signaleur et alerte vocale
  à proximité pendant la navigation. **Le Worker Cloudflare gratuit est
  déployé et son adresse publique est dans `js/config.js` : les signalements
  sont partagés entre automobilistes (modération réactive, expiration
  automatique).**

## Ce qui n'est PAS branché (jamais inventé)

- **Trafic officiel, chantiers officiels et police officielle en direct** : aucune
  source officielle gratuite et mondiale n'est branchée. Les alertes sont
  communautaires et non officielles. Pistes futures : données ouvertes du
  Québec/Canada (511), TomTom/HERE/Google (payants).
- **Alertes officielles en direct** : les signalements partagés sont
  communautaires et non vérifiés par une autorité; ce n'est pas un flux
  officiel trafic/police/chantiers.
- **Suivi de personnes en temps réel** : demande un serveur (comptes, consentement,
  révocation). Phase suivante possible séparément; ce n'est pas le rôle du
  Worker d'alertes anonymes.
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
| Cloudflare Workers + D1 (actif) | Signalements communautaires partagés | 100 000 requêtes Worker/jour; D1 5 M lignes lues et 100 000 écrites/jour, 5 Go | Gratuit, limites dures sans carte |

Si l'application devient populaire, il faudra héberger ses propres tuiles/recherche
ou passer à un fournisseur payant (ex. MapTiler, Stadia, TomTom) pour respecter les
politiques d'usage. Aucun compte automobiliste et aucun paiement. La seule
valeur de configuration dans le navigateur sera l'adresse publique du Worker;
jamais un jeton Cloudflare ou un secret.

## Confidentialité

- Aucune position, adresse ou identité codée dans l'application.
- La position reste sur l'appareil, sauf les demandes nécessaires : recherche
  (texte cherché; position arrondie à ~1 km seulement si déjà activée, pour trier les résultats proches), itinéraire (départ/arrivée), lieux (centre de la zone).
  Aucune position envoyée « au cas où ».
- Favoris, historique, arrêts et trace : stockage local du navigateur.
- Signalements partagés (Cloudflare actif) : seulement le point choisi, le type, la description
  optionnelle et les confirmations sont partagés; aucun courriel, aucun suivi
  continu. Le centre utilisé pour chercher les alertes autour n'est pas
  enregistré dans les tables CapNord. Un identifiant d'appareil et l'IP sont
  hachés côté serveur pour anti-spam/votes, pas affichés publiquement.
- Le lien de partage contient les coordonnées dans l'adresse : ne l'envoie qu'aux
  personnes de confiance. Arrêter le partage ne retire pas un lien déjà envoyé.

## Signalements partagés (Cloudflare gratuit, activé le 2026-12-27)

Le guide complet, avec comparaison Firebase/Appwrite et limites officielles,
est dans `cloudflare/README.md`. En résumé, un écran à la fois :

1. Créer un compte Cloudflare gratuit; ne rien payer et arrêter si une carte
   ou un plan payant est demandé.
2. **Workers & Pages > Create application > GitHub**, autoriser seulement le
   dépôt **CapNord-GPS** si le choix est offert.
3. Dépôt `fornite-gamer/CapNord-GPS`, branche `main`, nom
   `capnord-gps-alertes`, **Root directory** `cloudflare`, build vide,
   deploy `npx wrangler deploy`, puis **Save and Deploy**.
4. Vérifier l'adresse `workers.dev` + `/health`, puis envoyer à Hana
   seulement cette adresse publique. Ne jamais envoyer mot de passe, jeton
   API ou code de vérification.
5. Mettre l'adresse dans `js/config.js` (`reportsApiUrl`), publier, vérifier
   « Partage communautaire actif », puis tester avec deux appareils.

Wrangler provisionne D1 automatiquement et le Worker crée ses tables au
premier appel. Sécurité : CORS limité à GitHub Pages, validation serveur,
coordonnées arrondies, appareil+IP hachés avec sel D1, anti-spam séparé par action (lecture sans compteur),
6 créations/heure, 60 votes/heure, 20 abus/heure, fusion des doublons à
250 m, expiration par type, retrait immédiat par le créateur, ou après 2 votes « plus là » d'autres automobilistes (davantage si des confirmations « encore là » existent), masquage après
3 abus distincts et nettoyage quotidien. Modération réactive; aucune
interface admin publique.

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
- `js/config.js` — adresse publique du Worker Cloudflare (partage actif)
- `js/i18n.js` — 8 langues, mêmes clés partout
- `cloudflare/` — Worker + D1 gratuit choisi, tests, schéma et guide de déploiement
- `supabase/signalements.sql` — ancienne alternative Supabase, non retenue car limite gratuite atteinte
- `manifest.webmanifest`, `service-worker.js`, `icons/` — installation PWA
- `confidentialite.html`, `conditions.html`, `suppression-donnees.html`,
  `legal.css`, `legal.js` — pages légales publiques en 8 langues (brouillon)
- `google-play/` — préparation, fiche multilingue, Sécurité des données
- `android/` — configuration Bubblewrap/TWA et modèle assetlinks

## Version 11 — les 8 ajouts

1. **Partage en temps réel** temporaire (15 min à 8 h), lien secret + code, arrêt/révocation, expiration, position actuelle écrasée sans historique dans Cloudflare D1.
2. **Essence et recharge** : lieux réels OpenStreetMap/Overpass; prix seulement communautaires, datés, confirmables, expirant après 7 jours. Aucune source gratuite fiable de prix à la pompe n’est branchée; aucun prix inventé. Open Charge Map exige une clé gratuite, donc non branché sans compte/clé.
3. **Radar météo** RainViewer (attribution affichée; gratuit personnel/petit communautaire, sans garantie; licence commerciale à revoir si usage commercial/volume).
4. **Cartes hors ligne** OpenFreeMap par petite zone : maximum 3 000 tuiles et 50 Mo par téléchargement, 4 requêtes parallèles, taille/suppression, visionneuse MapLibre. Les tuiles OpenStreetMap.org ne sont jamais pré-téléchargées en masse. Recherche/itinéraires restent en ligne.
5. **Maison, travail et favoris** locaux avec raccourcis.
6. **Camion/VR** : dimensions/poids enregistrés localement et évitements péages/autoroutes/traversiers envoyés à OSRM quand acceptés, avec repli explicite. Le routage public gratuit ne garantit pas hauteur/poids/longueur.
7. **Commandes vocales** du navigateur dans la langue choisie : maison, travail, démarrer/arrêter, destination, alertes, météo, essence, SOS. Disponibilité selon navigateur; audio possiblement traité par son fournisseur.
8. **SOS** : numéro local selon pays détecté (911 Canada/É.-U./Mexique, 112 Europe et plusieurs pays, 999 R.-U., 000 Australie, etc.), partage consenti et contact local. CapNord ne contacte jamais les secours automatiquement.
