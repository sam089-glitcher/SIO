import os
from typing import List, Optional
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

from .nlp_engine import assess_safety, classify_comment_lead, detect_duplicates_tfidf
from .providers import dispatch_analysis

app = FastAPI(
    title="Social Intelligence OS — AI Intelligence Service",
    version="1.0.0",
    description="NLP & LLM intelligence pipeline with provider abstraction and safety-first escalation.",
)


class ContentItem(BaseModel):
    contentId: str
    platform: str
    title: Optional[str] = None
    text: str
    hashtags: List[str] = Field(default_factory=list)
    comments: List[str] = Field(default_factory=list)
    commentItems: List["CommentItem"] = Field(default_factory=list)
    niche: Optional[str] = None


class CommentItem(BaseModel):
    commentId: str
    externalId: str
    text: str


class CorpusDoc(BaseModel):
    contentId: str
    text: str


class ProviderConfig(BaseModel):
    provider: str = "local_nlp"
    model: str = "sio-hybrid-nlp-v1"
    endpoint: Optional[str] = None
    apiKey: Optional[str] = None


class AnalyzeRequest(BaseModel):
    items: List[ContentItem]
    existingCorpus: List[CorpusDoc] = Field(default_factory=list)
    providerConfig: ProviderConfig = Field(default_factory=ProviderConfig)


@app.get("/health")
async def health():
    return {
        "status": "healthy",
        "service": "sio-ai-service",
        "supportedProviders": ["local_nlp", "openai", "huggingface", "local_llm"],
    }


@app.post("/analyze")
async def analyze(
    payload: AnalyzeRequest,
    x_ai_service_key: Optional[str] = Header(default=None),
):
    expected_key = os.getenv("AI_SERVICE_API_KEY")
    if expected_key and x_ai_service_key != expected_key:
        raise HTTPException(status_code=401, detail="Invalid AI service authentication key.")

    results = []
    for item in payload.items:
        try:
            res = await dispatch_analysis(item.model_dump(), payload.providerConfig.model_dump())
            signals = []
            max_safety = res.get("safetyLevel", "NONE")
            for comment in item.commentItems:
                comment_safety, comment_reason = assess_safety(comment.text)
                signal = classify_comment_lead(comment.text, res.get("safetyLevel", "NONE"))
                if comment_safety == "CRITICAL_SAFETY":
                    max_safety = "CRITICAL_SAFETY"
                elif comment_safety == "HIGH" and max_safety != "CRITICAL_SAFETY":
                    max_safety = "HIGH"
                if comment_safety in ("HIGH", "CRITICAL_SAFETY"):
                    res["humanReviewRecommended"] = True
                    res["safetyEscalationReason"] = comment_reason or "Sensitive public comment requires trained human review."
                signals.append({"commentId": comment.commentId, "externalId": comment.externalId, **signal})
            res["safetyLevel"] = max_safety
            if max_safety in ("HIGH", "CRITICAL_SAFETY"):
                for signal in signals:
                    signal.update({"leadIntent": "NONE", "leadScore": 0.0, "leadReason": "Safety-sensitive content requires human review.", "matchedKeywords": [], "suggestedResponseTopic": None})
            res["commentLeadSignals"] = signals
            results.append(res)
        except ValueError as err:
            raise HTTPException(status_code=400, detail=str(err)) from err
        except Exception as err:
            raise HTTPException(status_code=502, detail=f"AI provider failed: {err}") from err

    duplicate_pairs = detect_duplicates_tfidf(
        [(i.contentId, f"{i.title or ''} {i.text}".strip()) for i in payload.items],
        [(c.contentId, c.text) for c in payload.existingCorpus],
    )

    return {
        "results": results,
        "duplicatePairs": duplicate_pairs,
    }
