# Versions

La version n'est que dans `package.json` (champ `version`).

- **Publier une version** : dans la PR vers `main`, augmenter la version (`docker compose run --rm dev npm version X.Y.Z --no-git-tag-version`, qui met aussi à jour `package-lock.json`). Elle doit dépasser celle de `main` ; au merge, la release `vX.Y.Z` est publiée.
- **PR sans release** (README, CI…) : ne pas toucher à la version et mettre le label `sans-release` sur la PR. Le merge ne publie rien.

Le contrôle « version » de la PR bloque le merge si l'une de ces règles n'est pas suivie.
