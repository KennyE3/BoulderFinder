# Chercheur de blocs

Carte des blocs rocheux repérés dans le LiDAR public (swisstopo, IGN), pour le repérage d'escalade de bloc.

## Mise en route
1. Crée un dépôt **public** vide. La branche doit s'appeler `main`.
2. **Settings > Pages > Source** : choisis **GitHub Actions**. À faire avant l'étape 3.
3. **Add file > Upload files** : dépose tout le contenu de ce dossier, y compris `.github` (dossier caché : Cmd+Maj+. sur Mac, Ctrl+H sous Linux).
4. Onglet **Actions** : « Publier la page » se lance. L'adresse du site s'affiche dans le résultat.

## Lancer un scan
**Actions > Scanner des dalles > Run workflow**
- `essai` : le couloir Monthey, Dorénaz, Vernayaz, Trappistes, Fionnay (environ 115 km²).
- `valais` : le canton, par lots. Relance-le jusqu'à ce que « km² à scanner » arrive à 0 : les dalles déjà faites sont sautées.

Le résumé de chaque lancement donne le temps par km² et le nombre de blocs.

## Contenu
| Dossier | Rôle |
|---|---|
| `site/` | La page et les résultats (`site/data`) |
| `outils/worker.js` | Le moteur de détection, identique à celui de la page |
| `outils/dalles.mjs` | Choix des dalles : ni plaine (moins de 25 m de dénivelé), ni zones entièrement au-dessus de 2700 m |
| `outils/scan.mjs`, `outils/index.mjs` | Scan, puis rangement des résultats |

## Limites
Un point est une supposition, pas un bloc confirmé. Vérifie l'accès, les zones protégées et les propriétés privées avant d'y aller.

Données : © swisstopo, © IGN, © OFEV, © les contributeurs d'OpenStreetMap.
