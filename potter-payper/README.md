# Potter Payper — data et IA

Partie data et IA de Potter Payper, l'outil interne des commerciaux : à partir du compte rendu d'un rendez-vous client, il recommande le produit du catalogue qui a le plus de chances d'être retenu, et prépare l'argumentaire, l'email au client et la demande d'échantillon.

L'interface (Next.js) est dans le dépôt `hackathon-app`, dossier `potter-payper/`. Les deux dossiers se superposent pour former un seul projet Next.js : copier le contenu de celui-ci dans celui de l'app.

## Données

- `data/G04 - Base de données Givaudan (fictive).xlsx` : catalogue (600 produits), clients (500), conformité par pays (7 200 lignes), projets passés (10 800, gagnés ou perdus). Données fictives.
- `lib/base/import.ts` : import du classeur dans `data/base.db` (SQLite). Les onglets, les colonnes et les valeurs sont contrôlés (axes de 0 à 10, prix positifs, issue « Gagné » ou « Perdu ») ; une erreur cite l'onglet, la ligne et la colonne.
- `lib/base/store.ts` : la base est reconstruite automatiquement quand le classeur change. Un classeur importé depuis l'interface remplace l'actif, et l'ancien est archivé dans `data/archives/`, jamais supprimé.
- `lib/history.ts` : `data/historique.db` conserve les demandes (critères anonymes, ni texte ni nom de client), le suivi des affaires et les résultats de la veille.

## Modèle de probabilité de gain

`lib/base/win-model.ts` : régression logistique entraînée sur les 10 800 projets passés. Elle prend en compte la distance sensorielle avec le brief, le prix par rapport au budget et la conformité dans le pays.

- Sur 1 projet sur 5 mis de côté, elle classe un projet gagné au-dessus d'un projet perdu 78 % du temps. Les variantes testées (remise, délai, taille du client) ne font pas mieux.
- Elle est bien calibrée : un score de 75 % correspond à environ 75 % de projets gagnés.
- Chaque issue saisie par un commercial (gagné ou perdu) réentraîne le modèle, avec un poids 5 fois supérieur à une ligne du classeur.

`lib/atelier/recommend.ts` écarte les produits en rupture, ceux restreints dans le pays, ceux à plus de 30 % au-dessus du budget et ceux dont la tenue est insuffisante. Quand aucun produit ne passe un critère, le meilleur produit est quand même proposé, avec une alerte.

## IA locale (Ollama) et recherche web (SearXNG)

| Fichier | Rôle | Garde-fou |
| --- | --- | --- |
| `lib/atelier/brief-reader.ts` | Lit le compte rendu (catégorie, pays, budget, tenue, profil, notes, client). | Des règles traitent ce qui est explicite. Le pays proposé par l'IA est vérifié par rapport au lieu cité. Sans Ollama, les règles fonctionnent seules. |
| `lib/atelier/amounts.ts` | Lit le budget et la tenue. | Gère les fourchettes, ignore le prix actuel et comprend les nombres écrits en lettres. |
| `lib/atelier/market-context.ts` | Recherche des faits de marché sourcés. | L'IA choisit des phrases par leur numéro : elle ne recopie rien, donc elle ne peut rien inventer. |
| `lib/atelier/recommend.ts` (`writePitch`) | Rédige l'argumentaire. | Pas de chiffre inventé. Aucune donnée interne envoyée à l'IA. |
| `lib/atelier/email.ts` | Rédige l'email au client dans sa langue. | Écrit en français et contrôlé phrase par phrase, puis traduit ; la traduction est refusée si un chiffre ou un lien change. |
| `lib/atelier/claims.ts` | Contrôle commun à l'argumentaire et à l'email. | Aucune note du client (jasmin…) n'est attribuée au produit : la base ne liste pas d'ingrédients. |
| `lib/trend-watch.ts` | Veille tendances hebdomadaire. | Sujets tirés des demandes les plus fréquentes. |

Le texte du compte rendu n'est jamais envoyé sur internet : il ne va qu'à Ollama, en local. Seules des requêtes génériques partent vers le moteur de recherche.

## Lancer

```shell
cp docker/searxng/settings.example.yml docker/searxng/settings.yml   # puis remplacer secret_key
docker compose up -d                                                 # SearXNG sur 127.0.0.1:8888
ollama pull qwen2.5:7b
```

Puis lancer l'app (dépôt `hackathon-app`, dossier `potter-payper/`) : `npm install` puis `npm run dev` (port 3001).

## Évaluer

```shell
npm run eval    # l'app doit tourner sur http://localhost:3001
```

`scripts/eval/` contient 12 comptes rendus de test, dont des cas piégeux (négation, fourchette de budget, prix actuel, ville hors base, durée écrite en lettres). Dernier résultat :
- 89 vérifications sur 89 avec l'IA, 85 % sans IA ;
- 12 recommandations sur 12 respectent les contraintes.
