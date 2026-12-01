# Dictionnaire de données — Givaudan V2
Données entièrement synthétiques. CSV UTF-8 avec BOM, séparateur virgule, décimales avec point. Dates ISO AAAA-MM-JJ. Les volumes de référence excluent les doublons ajoutés.
Le score relevance_score est une évaluation simulée de correspondance, pas une probabilité. Les commentaires et dates d’évaluation sont exclus des prédicteurs. Les prix, volumes et délais ne sont pas utilisés pour générer la cible car absents du contrat API. Les scores simulés ne valident pas la pertinence réelle.
Les champs de préférences sont des entiers 0–10. Les identifiants sont des chaînes. Les catégories et régions suivent les énumérations du contrat discuté. target_region correspond à region dans la requête. Le score API match_score est un entier 0–100. Les anomalies ne sont pas localisées ici.
Relations : clients 1:N projets ; projets 1:N propositions ; produits 1:N propositions ; projets 1:1 comptes rendus. Les doublons bruts peuvent temporairement enfreindre ces cardinalités.

## produits.csv
| Colonne | Type logique | Signification |
|---|---|---|
| product_id | texte | Identifiant produit (PK dans produits, FK dans propositions) |
| product_type | texte | product type |
| product_name | texte | product name |
| product_category | texte | product category |
| family | texte | family |
| description | texte | description |
| gourmand | entier 0–10 | gourmand |
| premium | entier 0–10 | premium |
| naturel | entier 0–10 | naturel |
| audace | entier 0–10 | audace |
| bien_etre | entier 0–10 | bien etre |
| price_per_kg | décimal | price per kg |
| launch_date | date ISO | launch date |
| is_active | booléen | is active |

## clients.csv
| Colonne | Type logique | Signification |
|---|---|---|
| client_id | texte | Identifiant client (PK dans clients, FK dans projets) |
| client_name | texte | client name |
| client_type | texte | client type |
| sector | texte | sector |
| region | texte | Région du client |
| country | texte | country |
| company_size | texte | company size |
| annual_revenue_eur | décimal | annual revenue eur |
| registration_date | date ISO | registration date |

## projets.csv
| Colonne | Type logique | Signification |
|---|---|---|
| project_id | texte | Identifiant projet (PK dans projets, FK ailleurs) |
| client_id | texte | Identifiant client (PK dans clients, FK dans projets) |
| project_date | date ISO | project date |
| project_name | texte | project name |
| product_type | texte | product type |
| product_category | texte | product category |
| brief | texte | brief |
| target_region | texte | Marché cible du projet |
| gourmand | entier 0–10 | gourmand |
| premium | entier 0–10 | premium |
| naturel | entier 0–10 | naturel |
| audace | entier 0–10 | audace |
| bien_etre | entier 0–10 | bien etre |
| max_price_per_kg | décimal | max price per kg |
| estimated_volume_kg | entier | estimated volume kg |
| urgency | texte | urgency |

## propositions.csv
| Colonne | Type logique | Signification |
|---|---|---|
| proposal_id | texte | Clé primaire proposition |
| project_id | texte | Identifiant projet (PK dans projets, FK ailleurs) |
| product_id | texte | Identifiant produit (PK dans produits, FK dans propositions) |
| proposal_date | date ISO | proposal date |
| proposed_price_per_kg | décimal | proposed price per kg |
| proposed_volume_kg | entier | proposed volume kg |
| delivery_days | entier | delivery days |
| relevance_score | décimal | Cible de pertinence simulée 0–100 |
| evaluation_comment | texte | Commentaire après évaluation, exclu du modèle |
| evaluation_date | date ISO | Date après évaluation, exclue du modèle |

## comptes_rendus.csv
| Colonne | Type logique | Signification |
|---|---|---|
| report_id | texte | Clé primaire compte rendu |
| project_id | texte | Identifiant projet (PK dans projets, FK ailleurs) |
| meeting_date | date ISO | meeting date |
| report_text | texte | report text |
| language | texte | language |
| source | texte | source |