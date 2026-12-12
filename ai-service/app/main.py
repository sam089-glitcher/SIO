import os
from typing import List, Optional
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

from .nlp_engine import (
    assess_safety,
    classify_comment_lead,
    detect_duplicates_tfidf,
    run_local_nlp_analysis,
    synthesize_search_intelligence,
)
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


class SearchAnalyzeItem(BaseModel):
    contentId: str
    platform: str
    sourceType: str = "post"
    title: Optional[str] = None
    text: str
    hashtags: List[str] = Field(default_factory=list)
    publishedAt: Optional[str] = None


class HistoricalSnapshot(BaseModel):
    createdAt: str
    totalResults: int


class AnalyzeSearchRequest(BaseModel):
    query: str
    mode: str = "QUICK"
    items: List[SearchAnalyzeItem] = Field(default_factory=list)
    historicalSnapshots: List[HistoricalSnapshot] = Field(default_factory=list)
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
            niche_safety, niche_reason = assess_safety(item.niche or "")
            if niche_safety == "CRITICAL_SAFETY" or (niche_safety == "HIGH" and max_safety not in ("HIGH", "CRITICAL_SAFETY")):
                max_safety = niche_safety
                res["humanReviewRecommended"] = True
                res["safetyEscalationReason"] = niche_reason or "Sensitive task topic requires human review."
            for comment in item.commentItems:
                comment_safety, comment_reason = assess_safety(comment.text)
                signal = classify_comment_lead(comment.text, max_safety, item.text)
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


@app.post("/analyze-search")
async def analyze_search(
    payload: AnalyzeSearchRequest,
    x_ai_service_key: Optional[str] = Header(default=None),
):
    expected_key = os.getenv("AI_SERVICE_API_KEY")
    if expected_key and x_ai_service_key != expected_key:
        raise HTTPException(status_code=401, detail="Invalid AI service authentication key.")

    mode = (payload.mode or "QUICK").upper()
    cfg = payload.providerConfig.model_dump()
    analyses: List[dict] = []
    used_provider = "local_nlp"
    used_model = "sio-hybrid-nlp-v1"

    for idx, item in enumerate(payload.items):
        # QUICK mode keeps fast deterministic NLP; DEEP/TREND uses configured provider up to 15 items
        use_configured_provider = (
            mode in ("DEEP", "TREND")
            and cfg.get("provider") not in (None, "", "local_nlp")
            and idx < 15
        )
        if use_configured_provider:
            try:
                res = await dispatch_analysis(
                    {
                        "contentId": item.contentId,
                        "platform": item.platform,
                        "title": item.title,
                        "text": item.text,
                        "hashtags": item.hashtags,
                        "comments": [],
                        "niche": payload.query,
                    },
                    cfg,
                )
                used_provider = str(res.get("provider") or cfg.get("provider"))
                used_model = str(res.get("model") or cfg.get("model"))
                analyses.append(res)
                continue
            except Exception:
                # Fall back to deterministic local NLP cleanly per item if external LLM errors
                pass

        res = run_local_nlp_analysis(
            content_id=item.contentId,
            title=item.title,
            text=item.text,
            hashtags=item.hashtags,
            comments=[],
            niche=None,
        )
        analyses.append(res)

    duplicate_pairs = detect_duplicates_tfidf(
        [(i.contentId, f"{i.title or ''} {i.text}".strip()) for i in payload.items],
        [],
        threshold=0.88,
    )

    insights_report = synthesize_search_intelligence(
        query=payload.query,
        mode=mode,
        items=[i.model_dump() for i in payload.items],
        analyses=analyses,
        historical_snapshots=[h.model_dump() for h in payload.historicalSnapshots],
        provider_name=used_provider,
        model_name=used_model,
    )

    return {
        "results": analyses,
        "duplicatePairs": duplicate_pairs,
        "insightsReport": insights_report,
    }
