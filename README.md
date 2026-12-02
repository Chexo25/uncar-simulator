# Uncar Simulator

Application web qui simule le remplacement des trajets en voiture par des alternatives sans voiture, à partir de fichiers GeoJSON ou d'un classeur XLSX.

## Prérequis

- Bun
- Un serveur OpenTripPlanner accessible sur `http://127.0.0.1:8080`

## Démarrer

```sh
bun install
bun run dev
```

Chaque fichier GeoJSON représente une journée. Il est possible d'en sélectionner plusieurs à l'import, puis d'en ajouter d'autres sans perdre les journées déjà chargées. L'ordre des journées peut être modifié dans la liste d'import, puis appliqué à toute la page avec le bouton de validation. La carte commune s'ouvre à tout moment avec le bouton flottant « Carte ». L'application attend des segments dans `features` ; chaque segment doit avoir une géométrie avec au moins deux coordonnées et les propriétés `mode`, `distanceMeters` et `durationSeconds`. La date de la journée est lue dans le premier `startTime` valide des segments. Les propriétés `startTime` et `endTime` sont facultatives.

Un classeur XLSX peut aussi être importé directement pour recalculer ses déplacements en voiture. La première feuille doit contenir les colonnes `Date`, `Heure_dep`, `Duree`, `Mode`, `Dep_long`, `Dep_lat`, `Arr_long` et `Arr_lat` ; les autres colonnes d'origine sont conservées. Les dates sont projetées sur la même journée de la semaine dans la semaine courante pour utiliser les horaires FilBleu. Parmi les itinéraires proposés, l'application retient le plus court qui respecte les modes autorisés ; si le vélo est activé, la distance cumulée de ses tronçons doit aussi respecter la plage choisie. Si aucun itinéraire avec vélo ne respecte cette plage, une recherche de secours est faite sans vélo parmi les autres modes autorisés. À la fin du calcul, un fichier `_sans_voiture.xlsx` est téléchargé avec les colonnes `Duree_sans_voiture_min`, `Mode_sans_voiture`, `Ecart_min` et `Statut_simulation`. Les déplacements qui ne peuvent pas être calculés sont signalés dans cette dernière colonne.

## Vérifier et construire

```sh
bun run check
bun run build
```
