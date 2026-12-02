from pathlib import Path

import pandas as pd

from recommandation_v2 import score_texte
from recommandation_v2 import generer_justifications


FICHIER = (
    Path(__file__).parent
    / "data"
    / "cleaned"
    / "produits.csv"
)

CRITERES = [
    "gourmand",
    "premium",
    "naturel",
    "audace",
    "bien_etre"
]


def recommander(
    univers,
    preferences,
    top_k=3,
    brief="",
    product_category=None
):

    produits = pd.read_csv(FICHIER)

    produits = produits[
        (produits["product_type"] == univers)
        & (produits["is_active"] == True)
    ]

    resultats = []

    for _, produit in produits.iterrows():

        ecarts = [
            abs(produit[c] - preferences[c])
            for c in CRITERES
        ]

        score_numerique = 100 * (
            1 - sum(ecarts) / (10 * len(CRITERES))
        )

        score_textuel = score_texte(
            brief,
            produit["product_text"]
        )

        score = score_numerique

        if brief.strip():
            score = (
                0.8 * score_numerique
                + 0.2 * score_textuel
            )

        description = produit["description"]

        if pd.isna(description):
            description = (
                f"{produit['product_name']} — "
                f"Famille : {produit['family']}."
            )

        produit_v2 = {
            "name": produit["product_name"],
            "family": produit["family"],
            "pitch": description,
            "gourmand": produit["gourmand"],
            "premium": produit["premium"],
            "naturel": produit["naturel"],
            "audace": produit["audace"],
            "bienetre": produit["bien_etre"]
        }

        preferences_v2 = preferences.copy()

        preferences_v2["bienetre"] = (
            preferences_v2.pop("bien_etre")
        )

        resultats.append({
            "id": produit["product_id"],
            "nom": produit["product_name"],
            "famille": produit["family"],
            "product_type": produit["product_type"],
            "score": round(score, 1),
            "description": description,
            "reasons": generer_justifications(
                produit_v2,
                preferences_v2,
                brief
            )
        })

    resultats.sort(
        key=lambda p: (-p["score"], p["id"])
    )

    return resultats[:top_k]


if __name__ == "__main__":

    preferences_client = {
        "gourmand": 8,
        "premium": 7,
        "naturel": 5,
        "audace": 9,
        "bien_etre": 6
    }

    recommandations = recommander(
        univers="parfum",
        preferences=preferences_client,
        top_k=3,
        brief=(
            "Je recherche un parfum chaleureux, "
            "gourmand et boisé."
        ),
        product_category="fine_fragrance"
    )

    print("=== RECOMMANDATIONS AVANT ML ===")

    for rang, produit in enumerate(
        recommandations, start=1
    ):

        print(f"\n{rang}. {produit['nom']}")
        print(f"ID : {produit['id']}")
        print(f"Famille : {produit['famille']}")
        print(f"Score : {produit['score']:.2f}/100")
        print(f"Description : {produit['description']}")

        print("Justifications :")

        for raison in produit["reasons"]:
            print(f"- {raison['explanation']}")