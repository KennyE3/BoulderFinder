# Chercheur de blocs

Carte interactive pour repérer des blocs d'escalade dans la nature à partir du LiDAR public. Elle fonctionne sur ordinateur et sur téléphone.

Le LiDAR traverse le feuillage : la carte montre donc aussi des blocs cachés en forêt, absents des cartes et des photos aériennes. Couverture : Suisse et France. Les résultats déjà calculés s'affichent sans attendre, le reste se scanne à la demande.

## Utiliser la carte

L'adresse du site se trouve dans **Settings > Pages**. Sur téléphone, « Ajouter à l'écran d'accueil » l'installe comme une application.

- **Secteurs** : carte dézoomée, chaque cercle indique combien de blocs se trouvent dans le coin. Le toucher zoome dessus.
- **Couleurs** : jaune moins de 4 m, orange de 4 à 6 m, rouge 6 m et plus.
- **Filtres** : hauteur et certitude. Une ligne indique combien de blocs la certitude masque ; **Voir** les affiche en cercles vides.
- **Masquer les blocs difficiles d'accès** (Suisse) : cache ceux à plus de 30 min de marche d'une route, ou sur une pente de plus de 40°. C'est une estimation : elle ignore les barrières, la neige et les interdictions.
- **Chercher aussi les blocs collés à la pente** (Suisse) : affiche en triangle des faces raides que le terrain rejoint en amont. Moins sûrs, donc désactivés au départ.
- **Bouton des couches**, en haut à droite : carte, photo ou relief, zones de tranquillité pour la faune, relief sans les arbres.
- **Liste** : les blocs à l'écran, triés par hauteur, temps de marche ou certitude.
- **Fiche d'un bloc** : vue 3D, coupe, photo, avis, note, accès, parcelle (Suisse), itinéraire et lien à partager. Les flèches passent au bloc suivant.
- **Scanner une zone** : touche les carrés de 1 km² à analyser. Chaque fichier pèse plusieurs centaines de Mo, mieux vaut être en wifi.
- **Replier le menu** : la flèche, ou un glissement vers le bas, laisse presque tout l'écran à la carte.

## Mon suivi

Chaque bloc peut être **À voir**, **Vu, à grimper** ou **Sans intérêt**. Dans ce dernier cas, la raison (arbre, talus, falaise, construction, ou vrai bloc pas intéressant) sert aussi à améliorer la détection.

Sur la page hébergée, avis, notes et blocs manquants s'enregistrent dans `donnees/suivi.json`. Ce fichier est **public**, comme le reste du dépôt, et son historique aussi.

- **Lire** : rien à faire, le suivi s'affiche sur tous les appareils.
- **Enregistrer** : colle une fois une clé d'accès GitHub dans **Mon suivi**. Crée-la sous **Settings > Developer settings > Fine-grained tokens**, limitée à ce seul dépôt, avec le droit **Contents : Read and write**. Elle reste dans le navigateur de l'appareil.
- **Sans clé ou sans réseau** : les changements restent sur l'appareil et partent plus tard.

## Ajouter des zones

**Actions > Scanner des dalles > Run workflow**, puis choisir la zone et le nombre maximum de km². Les dalles déjà calculées sont sautées : il suffit de relancer pour continuer. Après une mise à jour du calcul, celles de la version précédente sont remises à niveau en moins d'une minute chacune, sans compter dans le maximum. Le site se met à jour à la fin.

Les zones sont définies dans `outils/dalles.mjs`. Les dalles presque plates (moins de 25 m de dénivelé) et celles entièrement au-dessus de 2700 m sont ignorées.

## Comment ça marche

1. Le nuage de points d'une dalle de 1 km² est réduit au point le plus bas de chaque maille de 50 cm. Un feuillage laisse passer le laser, un rocher non. Sous les arbres denses, un second passage cherche les surfaces où les derniers échos s'arrêtent ensemble.
2. En Suisse, le modèle de terrain swissALTI3D sert de second avis. Il montre des blocs que le nuage de points voit mal, et l'inverse est vrai aussi. L'absence d'un bloc dans swissALTI3D ne le pénalise jamais.
3. La pente moyenne est retirée, puis le terrain est reconstruit sans les objets de moins de 15 m de large. La différence donne la hauteur de chaque bosse.
4. Chaque bosse reçoit une certitude : elle doit avoir des flancs raides, tomber sur presque tout son contour, arrêter le laser, et ne pas être collée à une maison ou à une route (carte swisstopo, Suisse seulement).
5. Un tri appris sur des points vérifiés écarte les talus et les pans de montagne : leur « hauteur » vient surtout de la pente. Les blocs collés à la pente sont cherchés à part : une face courte et raide, qui tourne autour du bloc et dépasse de chaque côté.
6. Le temps de marche est calculé sur une grille de 10 m, à partir des routes, pistes, sentiers et rivières de la carte swisstopo. Hors sentier, la marche est plus lente, et les pentes de plus de 50° sont infranchissables.

| Fichier | Rôle |
|---|---|
| `site/index.html` | La carte |
| `site/data/` | Les résultats, un fichier par km² |
| `donnees/suivi.json` | Le suivi, créé par la carte |
| `outils/worker.js` | La détection |
| `outils/dalles.mjs`, `scan.mjs`, `relief.mjs`, `index.mjs` | Choix des dalles, calcul, vues 3D, rangement |

## Avant d'aller sur place

Un point est une supposition, pas un bloc confirmé. Vérifie l'accès, les propriétés privées et les zones protégées : les zones de tranquillité pour la faune s'affichent avec le bouton des couches (Suisse).

## Données

© swisstopo (swissSURFACE3D, swissALTI3D, cartes), © IGN (LiDAR HD, cartes), © OFEV (zones de tranquillité), © les contributeurs d'OpenStreetMap.
