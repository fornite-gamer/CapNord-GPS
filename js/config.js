"use strict";
/* Configuration publique CapNord GPS.
   Après la création du projet Supabase séparé « CapNord-GPS » et l'exécution
   de supabase/signalements.sql, remplir seulement :
   - supabaseUrl : Project URL (https://...supabase.co)
   - supabasePublishableKey : clé publishable (sb_publishable_...)
   Ne jamais mettre ici une clé secret/service_role ni un mot de passe.
   Tant que ces deux valeurs sont vides, les signalements restent privés
   sur l'appareil et l'application affiche « partage pas encore activé ». */
window.CAPNORD_CONFIG = {
  supabaseUrl: "",
  supabasePublishableKey: ""
};
