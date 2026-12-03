import re


def verifier_reference(brief, produits):

    references = re.findall(
        r"\b(?:PARF|AROM)-\d+\b",
        brief.upper()
    )

    for reference in references:

        if reference not in produits["product_id"].values:

            return (
                f"La référence {reference} "
                "n'existe pas dans le catalogue."
            )

    return None
def verifier_famille(brief, produits):

    texte = brief.lower()

    synonymes = {
        "chocolat": "cacao",
        "bois": "boisé",
        "fruits rouges": "fruit rouge",
        "citron": "agrumes",
        "citronné": "agrumes",
        "fleurs": "floral"
    }

    for mot, famille in synonymes.items():
        texte = re.sub(
            rf"\b{re.escape(mot)}\b",
            famille,
            texte
        )

    references = re.findall(
        r"\b(?:PARF|AROM)-\d+\b",
        brief.upper()
    )

    familles = produits["family"].dropna().unique()

    familles_demandees = [
        famille for famille in familles
        if re.search(
            rf"\b{re.escape(famille)}\b",
            texte
        )
    ]

    for reference in references:

        produit = produits[
            produits["product_id"] == reference
        ]

        if produit.empty:
            continue

        famille_reelle = produit.iloc[0]["family"]

        if (
            familles_demandees
            and famille_reelle not in familles_demandees
        ):
            return (
                f"La référence {reference} appartient "
                f"à la famille '{famille_reelle}' "
                "selon notre catalogue."
            )

    return None
def verifier_perimetre(brief, produits):

    texte = brief.lower()

    mots_metier = {
        "parfum", "parfums", "fragrance",
        "arôme", "arômes", "arome", "aromes",
        "saveur", "saveurs", "senteur",
        "boisson", "boissons", "shampoing",
        "lessive", "cosmétique", "dessert",
        "chocolat", "citron", "bois",
        "citronné", "fruits rouges"
    }

    familles = set(
        produits["family"].dropna().str.lower()
    )

    categories = set(
        produits["product_category"].dropna()
    )

    vocabulaire = mots_metier | familles | categories

    if re.search(r"\b(?:PARF|AROM)-\d+\b", brief.upper()):
        return None

    for mot in vocabulaire:

        if re.search(rf"\b{re.escape(mot)}\b", texte):
            return None

    return (
        "Cette demande ne semble pas concerner "
        "notre domaine de recommandation. "
        "Veuillez préciser votre besoin en parfum ou en arôme."
    )
def extraire_familles(brief, produits):

    texte = brief.lower()

    synonymes = {
        "chocolat": "cacao",
        "bois": "boisé",
        "fruits rouges": "fruit rouge",
        "citron": "agrumes",
        "citronné": "agrumes",
        "citronnée": "agrumes",
        "fleurs": "floral"
    }

    for mot, famille in synonymes.items():
        texte = re.sub(
            rf"\b{re.escape(mot)}\b",
            famille,
            texte
        )

    familles = produits["family"].dropna().unique()

    return [
        famille for famille in familles
        if re.search(rf"\b{re.escape(famille)}\b", texte)
    ]


def verifier_ambiguite(brief, produits, product_category):

    texte = brief.lower()

    if re.search(r"\b(?:PARF|AROM)-\d+\b", brief.upper()):
        return None

    if product_category is not None:
        return None

    if extraire_familles(brief, produits):
        return None

    precisions = {
        "boisson", "boissons", "shampoing",
        "lessive", "maison", "dessert",
        "naturel", "premium", "bien-être", "audace"
    }

    for mot in precisions:
        if re.search(rf"\b{re.escape(mot)}\b", texte):
            return None

    return (
        "Votre demande manque de précisions. "
        "Veuillez indiquer la famille de produit "
        "ou l'utilisation souhaitée."
    )