# CapNord GPS — préparation Google Play

État au 2026-12-27 : préparation seulement. Aucun paiement, aucun nouveau
compte développeur, aucune fiche créée et aucune soumission.

## Décision d’architecture

Publier CapNord GPS comme **Trusted Web Activity (TWA)** avec Bubblewrap :
l’application Android ouvre la PWA HTTPS plein écran dans Chrome. Ce n’est pas
une réécriture native.

Conséquences honnêtes :

- Mises à jour web rapides sans nouveau AAB, sauf nom/icône/permissions/package.
- Position seulement au premier plan; aucun suivi arrière-plan.
- Navigation et voix peuvent être suspendues si Android/Chrome met la page en
  arrière-plan ou éteint l’écran.
- Voix = synthèse vocale du téléphone, qualité variable.
- Carte, recherche, itinéraires, lieux et alertes exigent Internet.
- Pas de cartes mondiales hors ligne, pas de trafic officiel en direct.
- Si assetlinks échoue, repli en Custom Tab avec interface navigateur.

## Bloquants avant AAB / soumission

1. **Domaine racine pour assetlinks** : le chemin GitHub Pages actuel ne
   contrôle pas `https://fornite-gamer.github.io/.well-known/assetlinks.json`.
   Domaine CapNord séparé recommandé. Voir `../android/README.md`.
2. **Icônes PNG publiques 512×512** : fichiers locaux présents, mais non
   publiés comme binaires; data URI/SVG insuffisants pour Bubblewrap.
3. **Environnement de build** : Node présent; Java, Android SDK, Gradle,
   keytool et Bubblewrap absents localement. Aucune installation lourde faite.
4. **Responsable légal et soutien** : compléter les pages légales et créer un
   courriel de soutien CapNord séparé. Ne pas réutiliser celui d’Envies
   secrètes et ne pas publier un courriel personnel sans décision explicite.
5. **Compte Play Console** : terminer le compte déjà commencé; ne pas créer
   un deuxième compte développeur pour CapNord.
6. **Captures réelles** : produire les captures téléphone et l’image de
   présentation après test de la TWA, sans adresse personnelle visible.
7. **Test fermé** : pour un compte personnel créé après le 13 novembre 2023,
   Google exige au moins 12 testeurs inscrits continuellement pendant 14 jours
   avant de demander l’accès production. Recruter plus que 12 personnes réelles.

## Pages publiques préparées

- Confidentialité : `https://fornite-gamer.github.io/CapNord-GPS/confidentialite.html`
- Conditions : `https://fornite-gamer.github.io/CapNord-GPS/conditions.html`
- Suppression des données :
  `https://fornite-gamer.github.io/CapNord-GPS/suppression-donnees.html`

Elles existent en français, anglais, espagnol, portugais, allemand, italien,
néerlandais et chinois avec `?lang=fr|en|es|pt|de|it|nl|zh`. Les liens dans
l’application suivent la langue choisie. Elles restent marquées brouillon tant
que responsable/contact ne sont pas complétés et relus.

Il n’y a **aucun compte utilisateur**. La suppression de compte Google Play ne
s’applique donc pas comme pour une application avec inscription; la page de
suppression explique le retrait d’un signalement, l’effacement local, la
désinstallation et les délais serveur.

## Contenu généré par les utilisateurs (UGC)

Les signalements routiers publics sont du contenu généré par les utilisateurs.
Préparation actuelle :

- Conditions publiques définissant les contenus interdits.
- Case d’acceptation des conditions avant le premier/envoi d’un signalement.
- Consentement séparé pour envoyer le point.
- Description limitée à 80 caractères; liens, courriels et téléphones rejetés.
- Bouton **Signaler un abus** sur chaque signalement partagé.
- Bouton **Bloquer ce signaleur** : le serveur masque ensuite les signalements
  du même créateur anonyme pour le bloqueur, sans exposer son identité.
- Expiration automatique, votes encore là/plus là, anti-spam, fusion des
  doublons, masquage après 3 abus distincts et journal de modération.
- Aucune messagerie, aucun profil public, aucune photo/vidéo utilisateur.

Limite à assumer devant Google : modération **réactive**, pas approbation
préalable, pour ne pas retarder une alerte routière. Il faudra surveiller les
abus et pouvoir retirer rapidement un contenu. Aucune interface admin publique
n’est exposée; prévoir une procédure interne de retrait d’urgence avant lancement.

## Sécurité des données — réponses exactes proposées

À revérifier dans Play Console au moment de remplir, car les libellés Google
peuvent changer. Ne pas déclarer « aucune donnée collectée » : des données
quittent l’appareil pour les services nécessaires.

### Données collectées / partagées

| Type Play | Collectée | Partagée* | Obligatoire ou facultative | Finalités | Traitement |
|---|---:|---:|---|---|---|
| Position précise | Oui | Oui, selon service | Facultative : seulement après permission/action | Fonctionnalité de l’application | Recherche proche arrondie ~1 km; itinéraire départ/arrivée; lieux centre/rayon; signalement point choisi arrondi 5 décimales; lecture alertes centre arrondi 3 décimales non enregistré dans D1 |
| Position approximative | Oui | Oui | Facultative | Fonctionnalité | Position récente locale arrondie 3 décimales; biais recherche ~1 km; IP peut donner une zone approximative aux fournisseurs |
| Historique de recherche dans l’application | Oui | Oui | Facultative : quand l’utilisateur cherche | Fonctionnalité | Texte envoyé à Photon et, en repli, Nominatim; historique de destinations conservé localement, pas sur serveur CapNord |
| Autre contenu généré par l’utilisateur | Oui | Oui | Facultative : seulement si signalement | Fonctionnalité | Type, description facultative, point, heure, votes, abus, blocage dans Cloudflare D1; visible des autres automobilistes jusqu’à expiration/retrait |
| Identifiants d’appareil ou autres identifiants | Oui | Non, si Cloudflare est seulement sous-traitant | Nécessaire pour les alertes partagées | Fonctionnalité, prévention de la fraude/sécurité | Identifiant aléatoire local envoyé au Worker; serveur conserve empreinte hachée salée avec IP, pas l’identifiant brut dans les tables; jeton de retrait local, empreinte hachée côté serveur |
| Autres actions / activité dans l’application | Oui | Non, si Cloudflare est seulement sous-traitant | Nécessaire pour alertes | Fonctionnalité, sécurité | Création, vote, abus, blocage, retrait et événements anti-spam horodatés avec empreinte d’acteur |
| Informations personnelles | Non demandées | Non | — | — | Aucun nom, courriel, compte, téléphone ou adresse de profil. Une description libre pourrait contenir une donnée si l’utilisateur l’écrit malgré les règles; liens/courriels/téléphones sont rejetés |
| Photos/vidéos/audio/contacts/calendrier/fichiers | Non | Non | — | — | Aucune fonction de ce type; export GPX local seulement |
| Diagnostics / plantages | Non par CapNord | Non | — | — | Aucun SDK analytics/crash. Les fournisseurs web voient les requêtes techniques nécessaires |

\* « Partagée » au sens Play dépend du rôle exact du fournisseur. OpenStreetMap,
Photon/Komoot, Nominatim, OSRM et Overpass reçoivent directement les requêtes
nécessaires; les déclarer prudemment comme partage/fournisseurs selon les
questions de la console. Cloudflare héberge le Worker/D1 pour CapNord : à
déclarer comme collecte et, si la console le demande, fournisseur de service,
pas vente de données. GitHub Pages héberge les fichiers statiques et reçoit les
requêtes de page. Aucune donnée n’est vendue; aucune publicité.

### Chiffrement, suppression, enfants

- Données en transit : HTTPS pour PWA, APIs et Worker.
- Suppression : retrait du propre signalement, effacement local, expiration;
  enregistrement serveur supprimé au plus tard 30 jours après expiration.
- Aucun compte : pas de suppression de compte; fournir l’URL suppression des
  données ci-dessus si la console demande un lien de suppression.
- Public cible : navigation générale. Ne pas cibler les enfants. Répondre au
  questionnaire de classification en déclarant contenu généré par les
  utilisateurs, partage de position et absence de messagerie/achats.
- Classification attendue : probablement grand public / faible, mais le
  résultat IARC de la console décide. Ne pas promettre un âge précis avant le
  questionnaire.

## Classification et déclarations Play

- Catégorie proposée : **Cartes et navigation**.
- Contenu UGC : oui, signalements routiers publics.
- Position précise : oui, premier plan seulement, fonction centrale de navigation.
- Position arrière-plan : non.
- Compte/connexion : non; aucun compte test avec mot de passe requis.
- Achats intégrés : non.
- Publicités : non.
- Messagerie/chat : non.
- Données de santé/financières : non.
- Application gouvernementale/officielle : non; alertes communautaires non officielles.

## Compte test pour les réviseurs

Aucun identifiant à fournir, car il n’y a pas de connexion. Instructions :

1. Ouvrir CapNord GPS et choisir la langue.
2. Autoriser la position précise au premier plan.
3. Rechercher une ville/adresse publique, calculer un itinéraire voiture.
4. Ouvrir Alertes, lire les conditions, cocher consentement du point et
   acceptation des conditions, créer un signalement de test, puis le retirer.
5. Sur un autre signalement, tester Signaler un abus et Bloquer ce signaleur.
6. En bas de l’application, ouvrir confidentialité, conditions et suppression.

Ne pas demander aux réviseurs de conduire ni de publier une adresse personnelle.

## Étapes pour le responsable, après le compte Play déjà commencé

1. Terminer le compte Play Console existant; ne pas en créer un deuxième.
2. Choisir/confirmer le domaine CapNord et le package `app.capnordgps.twa`.
3. Créer le courriel de soutien CapNord et compléter les pages légales.
4. Publier les vraies icônes PNG et l’assetlinks racine après AAB/Play Signing.
5. Construire/tester l’AAB dans un environnement Java/Android/Bubblewrap.
6. Dans Play Console : **Créer une application** CapNord GPS, langue par défaut
   français, application gratuite, déclarations demandées.
7. Téléverser l’AAB en **test interne**, récupérer l’empreinte Play App Signing,
   mettre à jour assetlinks et retester plein écran + position.
8. Remplir fiche multilingue, captures, classification, Sécurité des données,
   position/UGC et instructions réviseurs.
9. Lancer le **test fermé** avec plus de 12 testeurs réels pendant 14 jours.
10. Corriger les retours, demander l’accès production, puis soumettre.

Ne jamais envoyer dans le chat : mot de passe Google, code de vérification,
carte, pièce d’identité, keystore ou mots de passe de clé.

## Version 11 (8 ajouts) — impact Sécurité des données
- Partage de position en temps réel **seulement après consentement**, session temporaire Cloudflare D1 (position actuelle écrasée, sans historique), lien/code, arrêt/révocation, expiration 15 min–8 h. À déclarer : position précise partagée avec le fournisseur (Cloudflare) pendant la session, supprimée/effacée à l’arrêt ou l’expiration.
- Prix essence/recharge communautaires datés (7 jours) dans D1; lieux OpenStreetMap/Overpass; aucun prix officiel.
- Radar RainViewer et tuiles hors ligne OpenFreeMap (zone limitée 3 000 tuiles/50 Mo, cache local, suppression) : zone affichée/téléchargée transmise au fournisseur.
- Maison/travail/favoris, dimensions véhicule, contact d’urgence : locaux seulement.
- Commandes vocales : reconnaissance du navigateur, audio possiblement traité par son fournisseur; à déclarer selon le moteur réel de la TWA.
- SOS : aucun envoi automatique aux secours; appel par l’utilisateur.
