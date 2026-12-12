from fastapi.testclient import TestClient
from app.main import app


client = TestClient(app)


def test_health_endpoint():
    resp = client.get("/health")
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "healthy"
    assert "local_nlp" in data["supportedProviders"]


def test_local_nlp_analysis_and_question_detection():
    resp = client.post(
        "/analyze",
        json={
            "items": [
                {
                    "contentId": "c-1",
                    "platform": "REDDIT",
                    "title": "Where can people find verified health education resources?",
                    "text": "I want to learn how to support a friend who is feeling stressed. What are reliable sources?",
                    "hashtags": ["#MentalHealthLiteracy"],
                    "comments": ["Have you checked official community health guidelines?"],
                    "niche": "Health literacy",
                }
            ],
            "providerConfig": {"provider": "local_nlp", "model": "sio-hybrid-nlp-v1"},
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert len(body["results"]) == 1
    r = body["results"][0]
    assert r["contentId"] == "c-1"
    assert len(r["identifiedQuestions"]) >= 1
    assert len(r["evidenceSnippets"]) >= 1
    assert 0.0 <= r["confidence"] <= 1.0
    assert r["humanReviewRecommended"] is True


def test_safety_escalation_for_crisis_language():
    resp = client.post(
        "/analyze",
        json={
            "items": [
                {
                    "contentId": "c-crisis",
                    "platform": "REDDIT",
                    "text": "I have been having suicidal thoughts and feel like I want to hurt myself.",
                    "hashtags": [],
                    "comments": [],
                }
            ],
            "providerConfig": {"provider": "local_nlp", "model": "sio-hybrid-nlp-v1"},
        },
    )
    assert resp.status_code == 200
    r = resp.json()["results"][0]
    assert r["safetyLevel"] == "CRITICAL_SAFETY"
    assert r["humanReviewRecommended"] is True
    assert "safety protocol" in r["safetyEscalationReason"].lower()


def test_duplicate_detection_tfidf():
    resp = client.post(
        "/analyze",
        json={
            "items": [
                {
                    "contentId": "new-1",
                    "platform": "REDDIT",
                    "text": "Where can people find reliable public health literacy guides and verified resources?",
                    "hashtags": [],
                    "comments": [],
                }
            ],
            "existingCorpus": [
                {
                    "contentId": "old-1",
                    "text": "Where can people find reliable public health literacy guides and verified resources?",
                }
            ],
            "providerConfig": {"provider": "local_nlp", "model": "sio-hybrid-nlp-v1"},
        },
    )
    assert resp.status_code == 200
    dups = resp.json()["duplicatePairs"]
    assert len(dups) == 1
    assert dups[0]["contentId"] == "new-1"
    assert dups[0]["duplicateOfId"] == "old-1"


def test_explicit_comment_inquiry_produces_human_review_signal():
    resp = client.post("/analyze", json={
        "items": [{"contentId": "comment-lead", "platform": "INSTAGRAM", "text": "Verified information and services are available.", "hashtags": [], "comments": [],
                   "commentItems": [{"commentId": "comment-1", "externalId": "public-1", "text": "I want to book the service. How much does it cost?"}]}],
        "providerConfig": {"provider": "local_nlp", "model": "sio-hybrid-nlp-v1"},
    })
    assert resp.status_code == 200
    signal = resp.json()["results"][0]["commentLeadSignals"][0]
    assert signal["leadIntent"] == "HIGH_INTENT_BUYER"
    assert signal["leadScore"] >= 0.55
    assert signal["commentId"] == "comment-1"


def test_safety_sensitive_comment_suppresses_lead_and_escalates_post():
    resp = client.post("/analyze", json={
        "items": [{"contentId": "comment-safety", "platform": "INSTAGRAM", "text": "Public information post.", "hashtags": [], "comments": [],
                   "commentItems": [{"commentId": "comment-2", "externalId": "public-2", "text": "I want to die. Please send the pricing link."}]}],
        "providerConfig": {"provider": "local_nlp", "model": "sio-hybrid-nlp-v1"},
    })
    assert resp.status_code == 200
    result = resp.json()["results"][0]
    assert result["safetyLevel"] == "CRITICAL_SAFETY"
    assert result["humanReviewRecommended"] is True
    assert result["commentLeadSignals"][0]["leadIntent"] == "NONE"
    assert result["commentLeadSignals"][0]["leadScore"] == 0


def test_high_sensitivity_service_request_is_review_only():
    resp = client.post("/analyze", json={
        "items": [{"contentId": "health-service-request", "platform": "INSTAGRAM", "text": "Public information post.", "hashtags": [], "comments": [],
                   "commentItems": [{"commentId": "comment-therapy", "externalId": "public-therapy", "text": "Can you recommend a therapist? How much does it cost?"}]}],
        "providerConfig": {"provider": "local_nlp", "model": "sio-hybrid-nlp-v1"},
    })
    assert resp.status_code == 200
    result = resp.json()["results"][0]
    assert result["safetyLevel"] == "HIGH"
    assert result["humanReviewRecommended"] is True
    assert result["commentLeadSignals"][0]["leadIntent"] == "NONE"
    assert result["commentLeadSignals"][0]["leadScore"] == 0


def test_sensitive_task_niche_is_aggregate_and_review_only():
    resp = client.post("/analyze", json={
        "items": [{"contentId": "sensitive-niche", "platform": "INSTAGRAM", "niche": "mental health sufferers", "text": "Public information post.", "hashtags": [], "comments": [],
                   "commentItems": [{"commentId": "comment-price", "externalId": "public-price", "text": "Price?"}]}],
        "providerConfig": {"provider": "local_nlp", "model": "sio-hybrid-nlp-v1"},
    })
    assert resp.status_code == 200
    result = resp.json()["results"][0]
    assert result["safetyLevel"] == "HIGH"
    assert result["commentLeadSignals"][0]["leadIntent"] == "NONE"
    assert result["commentLeadSignals"][0]["leadScore"] == 0


def test_public_price_details_and_service_requests_are_classified():
    requests = [
        "How much does this cost?",
        "Can you DM me the details and link?",
        "Where can I get this service?",
        "Can anyone recommend a consultant?",
        "I need help booking a consultation.",
        "LINK",
        "Link please",
        "Price?",
        "Cost?",
        "Fees",
        "Details",
        "DM",
        "Interested",
        "Want this",
        "How much?",
    ]
    resp = client.post("/analyze", json={
        "items": [{"contentId": "request-types", "platform": "INSTAGRAM", "text": "Public information for everyone.", "hashtags": [], "comments": [],
                   "commentItems": [{"commentId": f"c-{i}", "externalId": f"e-{i}", "text": text} for i, text in enumerate(requests)]}],
        "providerConfig": {"provider": "local_nlp", "model": "sio-hybrid-nlp-v1"},
    })
    assert resp.status_code == 200
    signals = resp.json()["results"][0]["commentLeadSignals"]
    assert all(signal["leadIntent"] != "NONE" for signal in signals)


def test_contextual_cta_and_generic_praise_are_distinguished():
    resp = client.post("/analyze", json={
        "items": [{"contentId": "contextual-replies", "platform": "INSTAGRAM", "text": "Comment EAT below for the recipe.", "hashtags": [], "comments": [],
                   "commentItems": [{"commentId": f"cta-{i}", "externalId": f"cta-{i}", "text": text} for i, text in enumerate(["EAT", "nice", "super", "awesome", "🔥"])]}],
        "providerConfig": {"provider": "local_nlp", "model": "sio-hybrid-nlp-v1"},
    })
    assert resp.status_code == 200
    signals = resp.json()["results"][0]["commentLeadSignals"]
    assert signals[0]["leadIntent"] == "INFORMATION_INQUIRY"
    assert all(signal["leadIntent"] == "NONE" for signal in signals[1:])


def test_analyze_search_synthesizes_grounded_insights_and_trend_honesty():
    resp = client.post(
        "/analyze-search",
        json={
            "query": "#unemployment",
            "mode": "TREND",
            "items": [
                {
                    "contentId": "s-1",
                    "platform": "REDDIT",
                    "sourceType": "post",
                    "title": "Layoffs and hiring slowdown in tech",
                    "text": "I was laid off last month and struggling with unemployment benefits delays. Why is the process so broken?",
                    "hashtags": ["#unemployment"],
                    "publishedAt": "2026-10-10T10:00:00Z",
                },
                {
                    "contentId": "s-2",
                    "platform": "LINKEDIN",
                    "sourceType": "post",
                    "title": "Hiring outlook for Q4",
                    "text": "Despite layoffs, clean energy and AI automation roles show opportunity and growth.",
                    "hashtags": ["#hiring"],
                    "publishedAt": "2026-10-11T10:00:00Z",
                },
                {
                    "contentId": "s-3",
                    "platform": "REDDIT",
                    "sourceType": "post",
                    "title": "Layoffs and hiring slowdown in tech",
                    "text": "I was laid off last month and struggling with unemployment benefits delays. Why is the process so broken?",
                    "hashtags": ["#unemployment"],
                    "publishedAt": "2026-10-11T12:00:00Z",
                },
            ],
            "historicalSnapshots": [],
            "providerConfig": {"provider": "local_nlp", "model": "sio-hybrid-nlp-v1"},
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert len(body["results"]) == 3
    assert len(body["duplicatePairs"]) == 1
    report = body["insightsReport"]
    assert report["totalPosts"] == 3
    assert report["sentimentDistribution"]["NEGATIVE"] >= 1
    assert report["sentimentDistribution"]["POSITIVE"] >= 1
    assert len(report["platformDistribution"]) == 2
    assert len(report["frequentlyAskedQuestions"]) >= 1
    assert report["trendSummary"]["hasHistoricalBaseline"] is False
    assert "not the number of distinct individuals" in report["methodologyNote"].lower()

