"use strict";
/* Configuration publique CapNord GPS.
   Worker Cloudflare déployé; reportsApiUrl contient son adresse publique :
   https://capnord-gps-alertes.beaulieuroger98.workers.dev
   Aucun mot de passe, jeton Cloudflare ou secret ne va dans ce fichier.
   Si l'adresse est retirée, les signalements restent privés sur
   l'appareil et l'application affiche « partage pas encore activé ». */
window.CAPNORD_CONFIG = {
  reportsApiUrl: "https://capnord-gps-alertes.beaulieuroger98.workers.dev"
};
