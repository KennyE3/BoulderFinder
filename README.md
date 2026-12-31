# Chercheur de blocs

Carte interactive pour repérer des blocs d'escalade dans la nature à partir du LiDAR public. Elle fonctionne sur ordinateur et sur téléphone.

Le LiDAR traverse le feuillage : la carte montre donc aussi des blocs cachés en forêt, absents des cartes et des photos aériennes. Couverture : Suisse et France. Les résultats déjà calculés s'affichent sans attendre, le reste se scanne à la demande.

## Utiliser la carte

L'adresse du site se trouve dans **Settings > Pages**. Sur téléphone, « Ajouter à l'écran d'accueil » l'installe comme une application.

- **Vue d'ensemble** : plus un carré est foncé, plus il contient de blocs. Zoome pour les voir un par un.
- **Couleurs** : jaune moins de 4 m, orange de 4 à 6 m, rouge 6 m et plus.
- **Filtres** : hauteur minimale, hauteur maximale et certitude. Monte la certitude pour voir moins de points, mais plus sûrs.
- **Fiche d'un bloc** : vue 3D, coupe, photo aérienne, dimensions, coordonnées, itinéraire, favori et note.
- **Scanner ici** : analyse 1 km² pas encore calculé. Le fichier pèse plusieurs centaines de Mo, mieux vaut être en wifi.

Les favoris, les notes et les scans lancés depuis la carte restent dans le navigateur de l'appareil.

## Corriger la détection

Dans **Corriger les erreurs**, le tri présente les points un par un : bloc, arbre, construction, falaise, talus. On peut aussi signaler un bloc manquant. L'export produit un fichier `corrections-blocs.json`, qui sert à ajuster le calcul de la certitude.

## Ajouter des zones

**Actions > Scanner des dalles > Run workflow**, puis choisir la zone et le nombre maximum de km². Les dalles déjà calculées sont sautées : il suffit de relancer pour continuer. Le site se met à jour à la fin.

Les zones sont définies dans `outils/dalles.mjs`. Les dalles presque plates (moins de 25 m de dénivelé) et celles entièrement au-dessus de 2700 m sont ignorées.

## Comment ça marche

1. Le nuage de points d'une dalle de 1 km² est réduit au point le plus bas de chaque maille de 50 cm. Un feuillage laisse passer le laser, un rocher non.
2. Le terrain est reconstruit sans les objets de moins de 15 m de large. La différence donne la hauteur de chaque bosse.
3. Chaque bosse reçoit une certitude selon sa forme, sa rugosité, la pente autour et la part de points classés « bâtiment ».

| Fichier | Rôle |
|---|---|
| `site/index.html` | La carte |
| `site/data/` | Les résultats, un fichier par km² |
| `outils/worker.js` | La détection |
| `outils/dalles.mjs`, `scan.mjs`, `index.mjs` | Choix des dalles, calcul, rangement |

## Avant d'aller sur place

Un point est une supposition, pas un bloc confirmé. Vérifie l'accès, les propriétés privées et les zones protégées : les zones de tranquillité pour la faune s'affichent dans les filtres (Suisse).

## Données

© swisstopo (swissSURFACE3D, swissALTI3D, cartes), © IGN (LiDAR HD, cartes), © OFEV (zones de tranquillité), © les contributeurs d'OpenStreetMap.
