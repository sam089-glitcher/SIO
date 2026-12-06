import json
import os
from typing import Any, Dict, Optional
import httpx

from .nlp_engine import assess_safety, run_local_nlp_analysis


async def analyze_with_openai_compatible(
    *,
    base_url: str,
    api_key: Optional[str],
    model: str,
    provider_name: str,
    content_id: str,
    title: Optional[str],
    text: str,
    hashtags: list[str],
    comments: list[str],
    niche: Optional[str],
) -> Dict[str, Any]:
    if provider_name == "openai" and not api_key:
        raise ValueError("OpenAI provider selected, but no OpenAI API key is configured.")

    combined = f"{title or ''}\n{text}\n" + "\n".join(comments[:5])
    # Always enforce deterministic safety screening first so safety escalation cannot be bypassed
    det_safety, det_reason = assess_safety(combined)

    system_prompt = (
        "You are an ethical social-listening intelligence analyst. "
        "Analyse the provided public social post and return ONLY valid JSON with keys: "
        "primaryTopic (string), topicCluster (string), sentiment (POSITIVE|NEUTRAL|NEGATIVE|MIXED), "
        "sentimentScore (float -1..1), confidence (float 0..1), uncertaintyNotes (string), "
        "extractedKeywords (array of strings), identifiedQuestions (array of strings), "
        "contentGaps (array of strings), engagementInsight (string), trendSignal (string), "
        "educationalRecommendation (string), humanReviewRecommended (boolean), "
        "evidenceSnippets (array of {quote, reason}). "
        "STRICT RULES: Never infer personal medical diagnoses, never assign vulnerability scores, "
        "and never suggest contacting individuals directly."
    )

    user_prompt = json.dumps({
        "niche": niche,
        "title": title,
        "text": text[:3000],
        "hashtags": hashtags,
        "comments": comments[:5],
    })

    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    url = f"{base_url.rstrip('/')}/chat/completions"
    async with httpx.AsyncClient(timeout=45.0) as client:
        resp = await client.post(
            url,
            headers=headers,
            json={
                "model": model,
                "temperature": 0.2,
                "response_format": {"type": "json_object"},
                "messages": [
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_prompt},
                ],
            },
        )
        if resp.status_code >= 400:
            raise RuntimeError(f"{provider_name} API error {resp.status_code}: {resp.text[:240]}")

        data = resp.json()
        raw_content = data["choices"][0]["message"]["content"]
        parsed = json.loads(raw_content)

    baseline = run_local_nlp_analysis(content_id, title, text, hashtags, comments, niche)
    return {
        **baseline,
        "primaryTopic": parsed.get("primaryTopic") or baseline["primaryTopic"],
        "topicCluster": parsed.get("topicCluster") or baseline["topicCluster"],
        "sentiment": parsed.get("sentiment") if parsed.get("sentiment") in ("POSITIVE", "NEUTRAL", "NEGATIVE", "MIXED") else baseline["sentiment"],
        "sentimentScore": float(parsed.get("sentimentScore", baseline["sentimentScore"])),
        "confidence": float(parsed.get("confidence", baseline["confidence"])),
        "uncertaintyNotes": parsed.get("uncertaintyNotes") or baseline["uncertaintyNotes"],
        "extractedKeywords": parsed.get("extractedKeywords") or baseline["extractedKeywords"],
        "identifiedQuestions": parsed.get("identifiedQuestions") if isinstance(parsed.get("identifiedQuestions"), list) else baseline["identifiedQuestions"],
        "contentGaps": parsed.get("contentGaps") if isinstance(parsed.get("contentGaps"), list) else baseline["contentGaps"],
        "engagementInsight": parsed.get("engagementInsight") or baseline["engagementInsight"],
        "trendSignal": parsed.get("trendSignal") or baseline["trendSignal"],
        "educationalRecommendation": parsed.get("educationalRecommendation") or baseline["educationalRecommendation"],
        "humanReviewRecommended": bool(parsed.get("humanReviewRecommended", baseline["humanReviewRecommended"])) or det_safety in ("HIGH", "CRITICAL_SAFETY"),
        "safetyLevel": det_safety,
        "safetyEscalationReason": det_reason,
        "evidenceSnippets": parsed.get("evidenceSnippets") or baseline["evidenceSnippets"],
        "provider": provider_name,
        "model": model,
    }


async def analyze_with_huggingface(
    *,
    api_token: Optional[str],
    model: str,
    content_id: str,
    title: Optional[str],
    text: str,
    hashtags: list[str],
    comments: list[str],
    niche: Optional[str],
) -> Dict[str, Any]:
    if not api_token:
        raise ValueError("Hugging Face provider selected, but no HUGGINGFACE_API_TOKEN is configured.")

    baseline = run_local_nlp_analysis(content_id, title, text, hashtags, comments, niche)
    url = f"https://api-inference.huggingface.co/models/{model}"
    async with httpx.AsyncClient(timeout=30.0) as client:
        resp = await client.post(
            url,
            headers={"Authorization": f"Bearer {api_token}"},
            json={"inputs": f"{title or ''} {text}"[:512]},
        )
        if resp.status_code >= 400:
            raise RuntimeError(f"Hugging Face API error {resp.status_code}: {resp.text[:240]}")
        payload = resp.json()

    # Standard HF sequence classification output: [[{"label": "...", "score": 0.9}, ...]]
    candidates = payload[0] if isinstance(payload, list) and payload and isinstance(payload[0], list) else payload
    if isinstance(candidates, list) and candidates:
        top = max(candidates, key=lambda x: x.get("score", 0))
        label_raw = str(top.get("label", "")).upper()
        score = float(top.get("score", 0.6))
        if "POS" in label_raw or label_raw == "LABEL_2":
            baseline["sentiment"] = "POSITIVE"
            baseline["sentimentScore"] = round(score, 3)
        elif "NEG" in label_raw or label_raw == "LABEL_0":
            baseline["sentiment"] = "NEGATIVE"
            baseline["sentimentScore"] = round(-score, 3)
        else:
            baseline["sentiment"] = "NEUTRAL"
            baseline["sentimentScore"] = 0.0
        baseline["confidence"] = round(score, 3)
        baseline["uncertaintyNotes"] = f"Hugging Face model ({model}) sentiment classification paired with deterministic safety & topic extraction."

    baseline["provider"] = "huggingface"
    baseline["model"] = model
    return baseline


async def dispatch_analysis(item: Dict[str, Any], provider_config: Dict[str, Any]) -> Dict[str, Any]:
    provider = provider_config.get("provider") or os.getenv("AI_DEFAULT_PROVIDER", "local_nlp")
    model = provider_config.get("model") or ""
    api_key = provider_config.get("apiKey")
    endpoint = provider_config.get("endpoint")

    if provider == "openai":
        return await analyze_with_openai_compatible(
            base_url=endpoint or "https://api.openai.com/v1",
            api_key=api_key or os.getenv("OPENAI_API_KEY"),
            model=model or os.getenv("OPENAI_MODEL", "gpt-4o-mini"),
            provider_name="openai",
            content_id=item["contentId"],
            title=item.get("title"),
            text=item["text"],
            hashtags=item.get("hashtags", []),
            comments=item.get("comments", []),
            niche=item.get("niche"),
        )

    if provider == "local_llm":
        return await analyze_with_openai_compatible(
            base_url=endpoint or os.getenv("LOCAL_LLM_BASE_URL", "http://localhost:11434/v1"),
            api_key=api_key,
            model=model or os.getenv("LOCAL_LLM_MODEL", "llama3.2"),
            provider_name="local_llm",
            content_id=item["contentId"],
            title=item.get("title"),
            text=item["text"],
            hashtags=item.get("hashtags", []),
            comments=item.get("comments", []),
            niche=item.get("niche"),
        )

    if provider == "huggingface":
        return await analyze_with_huggingface(
            api_token=api_key or os.getenv("HUGGINGFACE_API_TOKEN"),
            model=model or os.getenv("HUGGINGFACE_MODEL", "cardiffnlp/twitter-roberta-base-sentiment-latest"),
            content_id=item["contentId"],
            title=item.get("title"),
            text=item["text"],
            hashtags=item.get("hashtags", []),
            comments=item.get("comments", []),
            niche=item.get("niche"),
        )

    return run_local_nlp_analysis(
        content_id=item["contentId"],
        title=item.get("title"),
        text=item["text"],
        hashtags=item.get("hashtags", []),
        comments=item.get("comments", []),
        niche=item.get("niche"),
    )
