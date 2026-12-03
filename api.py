"""API de recherche documentaire et de recommandation Givaudan.

Lancement :
    uvicorn api:app --reload
Swagger : http://localhost:8000/docs
"""
from validation_brief import (
    verifier_reference,
    verifier_famille,
    verifier_perimetre,
    verifier_ambiguite
)
from recommandation_v3 import charger_produits
from typing import Literal
import logging

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, field_validator, ValidationInfo
from pydantic.json_schema import SkipJsonSchema

import config
import rag
from recommandation_v2_comparaison import recommander as recommander_avant_ml
from recommandation_v3 import recommander as recommander_apres_ml


logger = logging.getLogger(__name__)


SYSTEM_PROMPT = """Tu es un assistant documentaire spécialisé dans les informations sur Givaudan et ses clients.

Règles :
- Réponds uniquement à partir des documents fournis dans le contexte.
- N'invente aucune information, aucun chiffre et aucune source.
- Si les documents ne permettent pas de répondre, indique clairement que l'information n'est pas disponible dans les sources.
- Utilise plusieurs passages pertinents lorsque cela permet de donner une réponse plus complète.
- Distingue les faits des scénarios fictifs présents dans les documents.
- Réponds en français, de manière claire, précise et professionnelle.
- Reste concis, mais donne suffisamment de détails pour répondre à la question.
"""


app = FastAPI(
    title="Givaudan Data API",
    description="API de recherche documentaire et de recommandation de produits Givaudan.",
    version="1.0.0",
)


class DetailErreur(BaseModel):
    field: str
    message: str


class ErreurValidation(BaseModel):
    code: Literal["VALIDATION_ERROR"]
    message: str
    details: list[DetailErreur]


class ErreurService(BaseModel):
    code: Literal["SERVICE_UNAVAILABLE"]
    message: str
    details: list[DetailErreur]


class ReponseErreurValidation(BaseModel):
    error: ErreurValidation


class ReponseErreurService(BaseModel):
    error: ErreurService


@app.exception_handler(RequestValidationError)
async def gerer_erreur_validation(
    request: Request,
    exc: RequestValidationError
):
    if request.url.path not in ("/ask", "/ask/v2"):
        return await request_validation_exception_handler(
            request,
            exc
        )

    details = []

    for erreur in exc.errors():

        champ = ".".join(
            str(element)
            for element in erreur["loc"]
            if element != "body"
        ) or "body"

        type_erreur = erreur["type"]

        if type_erreur == "missing":
            message = "Ce champ est obligatoire."

        elif (
            champ.startswith("preferences.")
            and type_erreur in (
                "int_type",
                "int_parsing",
                "int_from_float",
                "greater_than_equal",
                "less_than_equal"
            )
        ):
            message = (
                "La valeur doit être un entier "
                "compris entre 0 et 10."
            )

        elif type_erreur == "literal_error":
            message = "La valeur renseignée n'est pas autorisée."

        elif type_erreur == "string_type":
            message = "La valeur doit être une chaîne de caractères."

        elif type_erreur == "value_error":
            message = erreur["msg"].removeprefix(
                "Value error, "
            )

        elif type_erreur == "json_invalid":
            message = "Le contenu JSON est invalide."

        else:
            message = "La valeur renseignée est invalide."

        details.append({
            "field": champ,
            "message": message
        })

    return JSONResponse(
        status_code=422,
        content={
            "error": {
                "code": "VALIDATION_ERROR",
                "message": "Certaines données sont invalides.",
                "details": details
            }
        }
    )


class AskRequest(BaseModel):
    question: str = Field(
        ...,
        min_length=1,
        examples=[
            "Quels sont les principaux domaines d'activité de Givaudan ?"
        ]
    )

    top_k: int = Field(
        config.TOP_K,
        ge=1,
        le=20,
        description="Nombre maximum de passages pertinents à récupérer."
    )


class Source(BaseModel):
    chapter: str
    text: str
    score: float = Field(
        description="Similarité cosinus (1 = identique)"
    )


class AskResponse(BaseModel):
    question: str
    answer: str
    model: str
    sources: list[Source]


def retrieve(question: str, top_k: int) -> list[Source]:
    collection = rag.get_collection()

    if collection.count() == 0:
        raise HTTPException(
            503,
            "La base est vide : lance d'abord `python ingest.py`."
        )

    result = collection.query(
        query_embeddings=[rag.embed_query(question)],
        n_results=min(top_k, collection.count()),
    )

    return [
        Source(
            chapter=meta.get(
                "chapter",
                meta.get("categorie", "Non renseigné")
            ),
            text=doc,
            score=round(1 - dist, 4)
        )
        for doc, meta, dist in zip(
            result["documents"][0],
            result["metadatas"][0],
            result["distances"][0]
        )
    ]


@app.get("/health", tags=["Système"])
def health():
    """Vérifie que la base est chargée et indique les modèles utilisés."""

    return {
        "status": "ok",
        "chunks": rag.get_collection().count(),
        "llm_model": config.LLM_MODEL,
        "embed_model": config.EMBED_MODEL,
    }


@app.post(
    "/search",
    response_model=list[Source],
    tags=["Givaudan RAG"]
)
def search(req: AskRequest):
    """Retourne seulement les passages pertinents (sans appeler le LLM)."""

    return retrieve(req.question, req.top_k)


@app.post(
    "/document/ask",
    response_model=AskResponse,
    tags=["Givaudan RAG"]
)
def ask_document(req: AskRequest):
    """Génère une réponse à une question sur Givaudan à partir des documents pertinents retrouvés dans la base vectorielle."""

    sources = retrieve(req.question, req.top_k)

    context = "\n\n---\n\n".join(
        f"[{s.chapter}]\n{s.text}"
        for s in sources
    )

    messages = [
        {
            "role": "system",
            "content": SYSTEM_PROMPT
        },
        {
            "role": "user",
            "content": (
                f"Informations issues des documents sur Givaudan :"
                f"\n\n{context}\n\nQuestion : {req.question}"
            )
        },
    ]

    try:
        answer = rag.chat(messages)

    except Exception as exc:
        raise HTTPException(
            502,
            f"Erreur Ollama : {exc}"
        ) from exc

    return AskResponse(
        question=req.question,
        answer=answer.strip(),
        model=config.LLM_MODEL,
        sources=sources
    )


class PreferencesProduit(BaseModel):
    gourmand: int = Field(..., ge=0, le=10, strict=True)
    premium: int = Field(..., ge=0, le=10, strict=True)
    naturel: int = Field(..., ge=0, le=10, strict=True)
    audace: int = Field(..., ge=0, le=10, strict=True)
    bien_etre: int = Field(..., ge=0, le=10, strict=True)


CATEGORIES_PARFUM = {
    "fine_fragrance",
    "body_hair_care",
    "home_laundry"
}

CATEGORIES_AROME = {
    "beverages",
    "snacks_confectionery",
    "dairy_desserts",
    "plant_based_protein",
    "wellness_supplements"
}


def supprimer_default_null(schema: dict):
    schema.pop("default", None)


class DemandeRecommandation(BaseModel):
    product_type: Literal["parfum", "arome"]

    brief: str

    preferences: PreferencesProduit

    region: Literal[
        "asia_pacific",
        "europe",
        "north_america",
        "latin_america",
        "middle_east_africa"
    ] | SkipJsonSchema[None] = Field(
        default=None,
        json_schema_extra=supprimer_default_null
    )

    product_category: Literal[
        "fine_fragrance",
        "body_hair_care",
        "home_laundry",
        "beverages",
        "snacks_confectionery",
        "dairy_desserts",
        "plant_based_protein",
        "wellness_supplements"
    ] | SkipJsonSchema[None] = Field(
        default=None,
        json_schema_extra=supprimer_default_null
    )

    client_type: Literal[
        "multinational",
        "emerging_brand",
        "regional_local"
    ] | SkipJsonSchema[None] = Field(
        default=None,
        json_schema_extra=supprimer_default_null
    )

    @field_validator("brief")
    @classmethod
    def valider_brief(cls, value):
        value = value.strip()

        if not value:
            raise ValueError(
                "Le brief ne doit pas être vide."
            )

        return value

    @field_validator(
        "region",
        "product_category",
        "client_type",
        mode="before"
    )
    @classmethod
    def valider_champs_facultatifs(cls, value):
        if value is None:
            raise ValueError(
                "Ce champ doit être omis "
                "s'il n'est pas renseigné."
            )

        return value

    @field_validator("product_category")
    @classmethod
    def valider_categorie(
        cls,
        value,
        info: ValidationInfo
    ):
        product_type = info.data.get("product_type")

        if value is not None:

            if (
                product_type == "parfum"
                and value not in CATEGORIES_PARFUM
            ):
                raise ValueError(
                    "Catégorie incompatible avec le type parfum."
                )

            if (
                product_type == "arome"
                and value not in CATEGORIES_AROME
            ):
                raise ValueError(
                    "Catégorie incompatible avec le type arôme."
                )

        return value


class ProduitRecommande(BaseModel):
    id: str
    product_type: Literal["parfum", "arome"]
    name: str
    description: str


class Justification(BaseModel):
    criterion: Literal[
        "brief",
        "product_type",
        "gourmand",
        "premium",
        "naturel",
        "audace",
        "bien_etre",
        "region",
        "product_category",
        "client_type"
    ]

    explanation: str = Field(min_length=1)


class Recommandation(BaseModel):
    match_score: int = Field(ge=0, le=100, strict=True)
    product: ProduitRecommande
    reasons: list[Justification] = Field(min_length=1)
    limitations: list[str]


class ReponseSucces(BaseModel):
    status: Literal["success"]
    recommendation: Recommandation


class ReponseSansCorrespondance(BaseModel):
    status: Literal["no_match"]
    recommendation: None
    message: str


REPONSES_RECOMMANDATION = {
        200: {
            "description": "Recommandation ou absence de correspondance",
            "content": {
                "application/json": {
                    "examples": {
                        "success": {
                            "summary": "Recommandation réussie",
                            "value": {
                                "status": "success",
                                "recommendation": {
                                    "match_score": 85,
                                    "product": {
                                        "id": "PARF-042",
                                        "product_type": "parfum",
                                        "name": "Bois gourmand",
                                        "description": "Un parfum aux notes gourmandes et boisées."
                                    },
                                    "reasons": [
                                        {
                                            "criterion": "gourmand",
                                            "explanation": "Le profil gourmand du produit correspond à la préférence élevée du client."
                                        }
                                    ],
                                    "limitations": [
                                        "Le type de client renseigné n’est pas exploité par cette version du moteur."
                                    ]
                                }
                            }
                        },
                        "no_match": {
                            "summary": "Aucun produit correspondant",
                            "value": {
                                "status": "no_match",
                                "recommendation": None,
                                "message": "Aucun produit suffisamment pertinent n’a été trouvé pour ces critères."
                            }
                        }
                    }
                }
            }
        },
        422: {
            "model": ReponseErreurValidation,
            "description": "Données invalides",
            "content": {
                "application/json": {
                    "example": {
                        "error": {
                            "code": "VALIDATION_ERROR",
                            "message": "Certaines données sont invalides.",
                            "details": [
                                {
                                    "field": "preferences.audace",
                                    "message": "La valeur doit être un entier compris entre 0 et 10."
                                }
                            ]
                        }
                    }
                }
            }
        },
        503: {
            "model": ReponseErreurService,
            "description": "Service temporairement indisponible",
            "content": {
                "application/json": {
                    "example": {
                        "error": {
                            "code": "SERVICE_UNAVAILABLE",
                            "message": "Le service de recommandation est temporairement indisponible.",
                            "details": []
                        }
                    }
                }
            }
        }
}

def construire_reponse(req: DemandeRecommandation, moteur, utilise_categorie: bool):

    
    preferences = req.preferences.model_dump()

    try:

        if moteur is recommander_apres_ml:

            produits = charger_produits()

            erreur = verifier_reference(
                req.brief,
                produits
            )

            if not erreur:
                erreur = verifier_famille(
                    req.brief,
                    produits
                )

            if not erreur:
                erreur = verifier_perimetre(
                    req.brief,
                    produits
                )

            if not erreur:
                erreur = verifier_ambiguite(
                    req.brief,
                    produits,
                    req.product_category
                )

            if erreur:
                return {
                    "status": "no_match",
                    "recommendation": None,
                    "message": erreur
                }

        resultats = moteur(
            univers=req.product_type,
            preferences=preferences,
            top_k=1,
            brief=req.brief,
            product_category=req.product_category
        )

    except (OSError, ValueError, EOFError, ImportError, KeyError):
        logger.exception(
            "Les ressources du moteur de recommandation sont indisponibles."
        )

        return JSONResponse(
            status_code=503,
            content={
                "error": {
                    "code": "SERVICE_UNAVAILABLE",
                    "message": (
                        "Le service de recommandation "
                        "est temporairement indisponible."
                    ),
                    "details": []
                }
            }
        )

    if not resultats:
        return {
            "status": "no_match",
            "recommendation": None,
            "message": (
                "Aucun produit suffisamment pertinent "
                "n’a été trouvé pour ces critères."
            )
        }

    produit = resultats[0]

    limitations = []

    if req.region is not None:
        limitations.append(
            "La région renseignée n’est pas exploitée "
            "par cette version du moteur."
        )

    if req.product_category is not None and not utilise_categorie:
        limitations.append(
            "La catégorie de produit renseignée n’est pas exploitée "
            "par cette version du moteur."
        )

    if req.client_type is not None:
        limitations.append(
            "Le type de client renseigné n’est pas exploité "
            "par cette version du moteur."
        )

    return {
        "status": "success",
        "recommendation": {
            "match_score": round(produit["score"]),
            "product": {
                "id": produit["id"],
                "product_type": produit["product_type"],
                "name": produit["nom"],
                "description": produit["description"]
            },
            "reasons": produit["reasons"],
            "limitations": limitations
        }
    }


@app.post(
    "/ask",
    response_model=ReponseSucces | ReponseSansCorrespondance,
    responses=REPONSES_RECOMMANDATION,
    tags=["Recommandation produits"]
)
def recommend(req: DemandeRecommandation):
    """Recommande un produit avant Machine Learning."""
    return construire_reponse(req, recommander_avant_ml, False)


@app.post(
    "/ask/v2",
    response_model=ReponseSucces | ReponseSansCorrespondance,
    responses=REPONSES_RECOMMANDATION,
    tags=["Recommandation produits"]
)
def recommend_v2(req: DemandeRecommandation):
    """Recommande un produit avec le modèle Machine Learning."""
    return construire_reponse(req, recommander_apres_ml, True)
