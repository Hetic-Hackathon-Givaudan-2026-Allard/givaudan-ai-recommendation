from pathlib import Path
from validation_brief import extraire_familles
import joblib
import numpy as np
import pandas as pd


BASE_PATH = Path(__file__).parent

DATA_PATH = BASE_PATH / "data" / "cleaned"
MODEL_PATH = BASE_PATH / "models"

CRITERES = [
    "gourmand",
    "premium",
    "naturel",
    "audace",
    "bien_etre"
]


def charger_produits():
    return pd.read_csv(
        DATA_PATH / "produits.csv"
    )


def charger_modele(product_category):

    if product_category is None:
        model = joblib.load(
            MODEL_PATH / "model_sans_categorie.pkl"
        )

        features = joblib.load(
            MODEL_PATH / "features_sans_categorie.pkl"
        )

    else:
        model = joblib.load(
            MODEL_PATH / "model_recommandation.pkl"
        )

        features = joblib.load(
            MODEL_PATH / "features.pkl"
        )

    return model, features


def calculer_variables(
    produits,
    preferences,
    brief,
    product_category,
    tfidf
):

    variables = pd.DataFrame(index=produits.index)

    for critere in CRITERES:

        variables[f"gap_{critere}"] = (
            produits[critere] - preferences[critere]
        ).abs()

    if product_category is not None:

        variables["category_match"] = (
            produits["product_category"] == product_category
        ).astype(int)

    brief_vector = tfidf.transform([brief])

    product_vectors = tfidf.transform(
        produits["product_text"]
    )

    variables["text_similarity"] = (
        product_vectors @ brief_vector.T
    ).toarray().ravel()

    return variables


def generer_justifications(
    produit,
    preferences,
    product_category
):

    raisons = []

    criteres_tries = sorted(
        CRITERES,
        key=lambda c: abs(
            produit[c] - preferences[c]
        )
    )

    for critere in criteres_tries[:3]:

        note_produit = produit[critere]
        note_client = preferences[critere]

        ecart = abs(note_produit - note_client)

        raisons.append({
            "criterion": critere,
            "explanation": (
                f"Pour le critère {critere}, "
                f"le produit possède une note de "
                f"{note_produit:g}/10 contre "
                f"{note_client:g}/10 demandés, "
                f"soit un écart de {ecart:g} point(s)."
            )
        })

    if product_category is not None:

        if produit["product_category"] == product_category:

            raisons.append({
                "criterion": "product_category",
                "explanation": (
                    "Le produit appartient à la "
                    "catégorie demandée par le client."
                )
            })

        else:

            raisons.append({
                "criterion": "product_category",
                "explanation": (
                    "La catégorie du produit diffère "
                    "de celle demandée par le client."
                )
            })

    similarite = produit["text_similarity"]

    if similarite > 0:

        raisons.append({
            "criterion": "brief",
            "explanation": (
                "La similarité textuelle TF-IDF entre "
                "le brief et les informations du catalogue "
                f"est de {similarite:.2f} sur 1."
            )
        })

    return raisons


def recommander(
    univers,
    preferences,
    top_k=3,
    brief="",
    product_category=None
):

    produits = charger_produits()

    produits = produits[
    (produits["product_type"] == univers) &
    (produits["is_active"] == True)
    ].copy()
    familles = extraire_familles(brief, produits)

    if familles:
        produits = produits[
            produits["family"].isin(familles)
        ].copy()
    if produits.empty:
        return []

    model, features = charger_modele(product_category)

    tfidf = joblib.load(
        MODEL_PATH / "tfidf.pkl"
    )

    variables = calculer_variables(
        produits,
        preferences,
        brief,
        product_category,
        tfidf
    )

    predictions = model.predict(
        variables[features]
    )

    produits["score"] = np.clip(
        predictions, 0, 100
    )

    produits["text_similarity"] = (
        variables["text_similarity"]
    )

    produits = produits.sort_values(
        by=["score", "product_id"],
        ascending=[False, True]
    ).head(top_k)

    resultats = []

    for _, produit in produits.iterrows():

        description = produit["description"]

        if pd.isna(description):
            description = (
                f"{produit['product_name']} — "
                f"Famille : {produit['family']}."
            )

        resultats.append({
            "id": produit["product_id"],
            "nom": produit["product_name"],
            "famille": produit["family"],
            "product_type": produit["product_type"],
            "score": float(produit["score"]),
            "description": description,
            "reasons": generer_justifications(
                produit,
                preferences,
                product_category
            )
        })

    return resultats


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

    print("=== RECOMMANDATIONS V3 ===")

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