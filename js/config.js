"use strict";
/* Configuration publique CapNord GPS.
   Après le déploiement du Worker Cloudflare dans cloudflare/, remplir
   seulement reportsApiUrl avec son adresse publique, par exemple :
   https://capnord-gps-alertes.<sous-domaine>.workers.dev
   Aucun mot de passe, jeton Cloudflare ou secret ne va dans ce fichier.
   Tant que l'adresse est vide, les signalements restent privés sur
   l'appareil et l'application affiche « partage pas encore activé ». */
window.CAPNORD_CONFIG = {
  reportsApiUrl: ""
};
