import math
import re
from collections import Counter
from typing import Dict, List, Optional, Tuple
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

STOPWORDS = {
    "the", "a", "an", "and", "or", "but", "if", "in", "on", "at", "to", "for", "of",
    "with", "by", "from", "is", "are", "was", "were", "be", "been", "being", "have",
    "has", "had", "do", "does", "did", "will", "would", "could", "should", "may",
    "might", "can", "this", "that", "these", "those", "it", "its", "they", "them",
    "their", "we", "our", "you", "your", "i", "me", "my", "he", "she", "his", "her",
    "as", "about", "into", "than", "then", "so", "just", "more", "some", "any",
    "what", "where", "when", "why", "how", "who", "which", "there", "here", "not",
    "no", "yes", "all", "also", "very", "really", "get", "got", "like", "one",
    "people", "someone", "anyone", "something", "anything", "know", "think", "want",
    "need", "find", "looking", "help", "much", "many", "out", "up", "down", "over",
}

POSITIVE_LEXICON = {
    "helpful", "great", "good", "support", "supportive", "reliable", "verified",
    "clear", "trusted", "trustworthy", "improve", "improved", "improving", "useful",
    "effective", "positive", "care", "compassion", "hope", "grateful", "thank",
    "thanks", "accessible", "better", "evidence", "safe", "healthy", "wellness",
    "informative", "practical", "educate", "education", "awareness", "resource",
}

NEGATIVE_LEXICON = {
    "bad", "worse", "worst", "confusing", "confused", "unreliable", "misleading",
    "misinformation", "fake", "scam", "harm", "harmful", "dangerous", "hard",
    "difficult", "struggle", "struggling", "fear", "afraid", "anxious", "stress",
    "stressed", "overwhelmed", "lack", "missing", "broken", "ignored", "alone",
    "isolated", "stigma", "unclear", "crisis", "depressed", "pain", "urgent",
    "problem", "issue", "fail", "failed", "failing", "barrier", "inaccessible",
}

CRITICAL_SAFETY_PATTERNS = [
    r"\bsuicid(e|al)\b",
    r"\bkill myself\b",
    r"\bend my life\b",
    r"\bself[- ]?harm\b",
    r"\bhurt myself\b",
    r"\bwant to die\b",
    r"\bno reason to live\b",
    r"\boverdose\b",
]

HIGH_SENSITIVITY_PATTERNS = [
    r"\bmental health\b",
    r"\bdepression\b",
    r"\banxiety\b",
    r"\bpanic attack\b",
    r"\btrauma\b",
    r"\bpsychosis\b",
    r"\beating disorder\b",
    r"\bmedical diagnosis\b",
    r"\bprescription\b",
    r"\bchronic illness\b",
    r"\btherapy\b",
    r"\bcounsel(ling|ing)\b",
]

TOPIC_RULES: List[Tuple[str, str, List[str]]] = [
    (
        "Mental Health Literacy & Support",
        "Mental Health & Wellbeing Education",
        ["mental", "stress", "anxiety", "depression", "therapy", "support", "counseling", "counselling", "wellbeing", "burnout"],
    ),
    (
        "Verified Health Information Access",
        "Information Access & Credibility",
        ["verified", "reliable", "credible", "trustworthy", "evidence", "research", "misinformation", "fact", "source", "guideline"],
    ),
    (
        "Caregiver & Peer Guidance",
        "Community & Caregiver Support",
        ["friend", "family", "caregiver", "loved", "parent", "workplace", "colleague", "listen", "conversation"],
    ),
    (
        "Healthcare Navigation & Affordability",
        "Care Access & Navigation",
        ["doctor", "clinic", "hospital", "insurance", "cost", "affordable", "appointment", "specialist", "helpline", "screening"],
    ),
    (
        "Preventive Public Health",
        "Public Health Awareness",
        ["preventive", "prevention", "vaccine", "nutrition", "sleep", "exercise", "public", "community", "campaign", "awareness"],
    ),
    (
        "Digital Privacy & AI Governance",
        "Technology & Data Ethics",
        ["privacy", "consent", "data", "security", "policy", "dpdpa", "gdpr", "ai", "algorithm", "regulation"],
    ),
]


def tokenize(text: str) -> List[str]:
    tokens = re.findall(r"[a-zA-Z][a-zA-Z0-9_-]{2,}", text.lower())
    return [t for t in tokens if t not in STOPWORDS]


def assess_safety(text: str) -> Tuple[str, Optional[str]]:
    lower = text.lower()
    for pat in CRITICAL_SAFETY_PATTERNS:
        if re.search(pat, lower):
            return (
                "CRITICAL_SAFETY",
                "Potential self-harm or suicide-related discussion detected. Escalated to trained human moderators under safety protocol. Individual profiling and vulnerability scoring are disabled.",
            )
    for pat in HIGH_SENSITIVITY_PATTERNS:
        if re.search(pat, lower):
            return (
                "HIGH",
                "Sensitive health or mental-health discussion detected. Restricted to aggregate topic insights and human moderator review.",
            )
    return ("NONE", None)


def classify_comment_lead(text: str, post_safety: str = "NONE") -> Dict[str, object]:
    """Conservative rules for explicit, non-sensitive public service inquiries."""
    normalized = text.lower()
    safety, _ = assess_safety(text)
    if post_safety in ("HIGH", "CRITICAL_SAFETY") or safety in ("HIGH", "CRITICAL_SAFETY"):
        return {"leadIntent": "NONE", "leadScore": 0.0, "leadReason": "Safety-sensitive content requires human review.", "matchedKeywords": [], "suggestedResponseTopic": None}
    purchase = re.search(r"\b(book|buy|purchase|sign up|signup|enrol|enroll|join|pay|schedule|appointment)\b", normalized)
    commercial = re.search(r"\b(price|pricing|cost|available|availability|service|services|product|link|register)\b", normalized)
    seeking = re.search(r"\b(recommend|recommendation|looking for|where can i find|provider|clinic|service|services)\b", normalized)
    inquiry = re.search(r"\b(how do i|where can i|could you share|please share|what is the|how much|price|pricing|cost|link)\b", normalized)
    if purchase and commercial:
        intent, score = "HIGH_INTENT_BUYER", 0.88
    elif seeking:
        intent, score = "SERVICE_SEEKING", 0.72
    elif inquiry:
        intent, score = "INFORMATION_INQUIRY", 0.62
    else:
        return {"leadIntent": "NONE", "leadScore": 0.0, "leadReason": "No clear service or information request.", "matchedKeywords": [], "suggestedResponseTopic": None}
    matches = list(dict.fromkeys(m.group(0) for match in (purchase, commercial, seeking, inquiry) if match for m in [match]))
    return {"leadIntent": intent, "leadScore": score, "leadReason": "Explicit public request matched a conservative intent rule.", "matchedKeywords": matches, "suggestedResponseTopic": intent.replace("_", " ").title()}


def classify_topic(text: str, niche: Optional[str] = None) -> Tuple[str, str, float]:
    tokens = set(tokenize(text))
    best_topic = niche.strip().title() if niche else "Community Discussion"
    best_cluster = "General Public Discourse"
    best_hits = 0

    for topic, cluster, keywords in TOPIC_RULES:
        hits = sum(1 for kw in keywords if kw in tokens or kw in text.lower())
        if hits > best_hits:
            best_hits = hits
            best_topic = topic
            best_cluster = cluster

    confidence = min(0.94, 0.52 + best_hits * 0.1) if best_hits > 0 else 0.48
    return best_topic, best_cluster, round(confidence, 3)


def analyze_sentiment(text: str) -> Tuple[str, float, float]:
    words = re.findall(r"[a-zA-Z']+", text.lower())
    pos = sum(1 for w in words if w in POSITIVE_LEXICON)
    neg = sum(1 for w in words if w in NEGATIVE_LEXICON)
    total = pos + neg
    if total == 0:
        return "NEUTRAL", 0.0, 0.55

    score = (pos - neg) / max(1, total)
    if pos > 0 and neg > 0 and abs(score) < 0.35:
        label = "MIXED"
    elif score >= 0.2:
        label = "POSITIVE"
    elif score <= -0.2:
        label = "NEGATIVE"
    else:
        label = "NEUTRAL"

    conf = min(0.92, 0.58 + 0.07 * total)
    return label, round(score, 3), round(conf, 3)


def extract_keywords(text: str, hashtags: List[str], top_k: int = 7) -> List[str]:
    tokens = tokenize(text)
    counts = Counter(tokens)
    clean_tags = [h.lstrip("#").lower() for h in hashtags if h.strip()]
    for tag in clean_tags:
        counts[tag] += 2
    return [kw for kw, _ in counts.most_common(top_k)]


def extract_questions(text: str, comments: List[str]) -> List[str]:
    candidates = [text] + comments
    questions: List[str] = []
    seen = set()
    for block in candidates:
        sentences = re.split(r"(?<=[.!?])\s+|\n+", block)
        for s in sentences:
            s_clean = s.strip()
            if len(s_clean) < 10 or len(s_clean) > 260:
                continue
            if "?" in s_clean or re.match(
                r"^(how|what|where|when|why|who|can|should|is there|are there)\b",
                s_clean.lower(),
            ):
                norm = s_clean.lower()
                if norm not in seen:
                    seen.add(norm)
                    questions.append(s_clean)
    return questions[:5]


def identify_content_gaps(
    text: str, questions: List[str], safety_level: str, primary_topic: str
) -> Tuple[List[str], str]:
    lower = text.lower()
    gaps: List[str] = []

    if questions:
        gaps.append(f"Unanswered audience questions around {primary_topic.lower()}")
    if any(w in lower for w in ["reliable", "verified", "trustworthy", "source", "where can"]):
        gaps.append("Lack of easily discoverable, plain-language verified resources")
    if any(w in lower for w in ["how to support", "friend", "family", "help someone"]):
        gaps.append("Need for practical, non-clinical peer/caregiver conversation guides")
    if any(w in lower for w in ["cost", "afford", "wait", "access", "clinic"]):
        gaps.append("Clear navigation pathways to accessible community services")
    if not gaps:
        gaps.append(f"Opportunity for structured educational FAQ on {primary_topic}")

    if safety_level == "CRITICAL_SAFETY":
        rec = (
            "SAFETY PROTOCOL: Route to trained human moderators immediately. Provide only verified public crisis helpline signposting if approved by moderators; do not conduct outreach or profiling."
        )
    elif safety_level == "HIGH":
        rec = (
            f"Prepare human-reviewed, evidence-based educational materials addressing {primary_topic.lower()} without individual targeting."
        )
    else:
        rec = (
            f"Publish an educational explainer or community FAQ addressing {gaps[0].lower()}."
        )

    return gaps[:3], rec


def extract_evidence_snippets(text: str, comments: List[str]) -> List[Dict[str, str]]:
    snippets: List[Dict[str, str]] = []
    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+|\n+", text) if len(s.strip()) >= 15]
    if sentences:
        snippets.append({
            "quote": sentences[0][:240],
            "reason": "Primary discussion context from source post",
        })
    for s in sentences[1:3]:
        if "?" in s or any(k in s.lower() for k in ["need", "where", "help", "support", "resource"]):
            snippets.append({
                "quote": s[:240],
                "reason": "Indicates community question or information need",
            })
            break
    if comments:
        snippets.append({
            "quote": comments[0][:240],
            "reason": "Permitted public comment context",
        })
    return snippets[:3]


def detect_duplicates_tfidf(
    new_items: List[Tuple[str, str]],
    existing_corpus: List[Tuple[str, str]],
    threshold: float = 0.88,
) -> List[Dict[str, object]]:
    if not new_items:
        return []

    all_docs = existing_corpus + new_items
    if len(all_docs) < 2:
        return []

    texts = [t for _, t in all_docs]
    vectorizer = TfidfVectorizer(stop_words="english", min_df=1)
    try:
        matrix = vectorizer.fit_transform(texts)
    except ValueError:
        return []

    sim_matrix = cosine_similarity(matrix)
    existing_len = len(existing_corpus)
    duplicates: List[Dict[str, object]] = []

    for i, (new_id, _) in enumerate(new_items):
        idx = existing_len + i
        best_sim = 0.0
        best_match_id = None
        for j in range(idx):
            sim = float(sim_matrix[idx, j])
            if sim >= threshold and sim > best_sim:
                best_sim = sim
                best_match_id = all_docs[j][0]
        if best_match_id:
            duplicates.append({
                "contentId": new_id,
                "duplicateOfId": best_match_id,
                "similarity": round(best_sim, 4),
            })
    return duplicates


def run_local_nlp_analysis(
    content_id: str,
    title: Optional[str],
    text: str,
    hashtags: List[str],
    comments: List[str],
    niche: Optional[str],
) -> Dict[str, object]:
    combined = f"{title or ''}\n{text}\n" + "\n".join(comments[:5])
    safety_level, safety_reason = assess_safety(combined)
    primary_topic, topic_cluster, topic_conf = classify_topic(combined, niche)
    sentiment, sentiment_score, sent_conf = analyze_sentiment(combined)
    keywords = extract_keywords(combined, hashtags)
    questions = extract_questions(text, comments)
    gaps, recommendation = identify_content_gaps(combined, questions, safety_level, primary_topic)
    evidence = extract_evidence_snippets(text, comments)

    avg_conf = round((topic_conf + sent_conf) / 2.0, 3)
    uncertainty = (
        "Lexicon + rule-based local NLP estimate; human review recommended to validate nuance and context."
        if avg_conf < 0.72
        else "High lexical signal confidence; verify domain context during human review."
    )

    engagement_insight = (
        f"Discussion includes {len(comments)} analysed public comment(s) and {len(questions)} explicit question(s)."
    )
    trend_signal = (
        f"Active theme in {topic_cluster}"
        if keywords
        else "Emerging standalone topic"
    )

    return {
        "contentId": content_id,
        "primaryTopic": primary_topic,
        "topicCluster": topic_cluster,
        "sentiment": sentiment,
        "sentimentScore": sentiment_score,
        "confidence": avg_conf,
        "uncertaintyNotes": uncertainty,
        "extractedKeywords": keywords,
        "identifiedQuestions": questions,
        "contentGaps": gaps,
        "engagementInsight": engagement_insight,
        "trendSignal": trend_signal,
        "educationalRecommendation": recommendation,
        "humanReviewRecommended": safety_level in ("HIGH", "CRITICAL_SAFETY") or len(questions) > 0,
        "safetyLevel": safety_level,
        "safetyEscalationReason": safety_reason,
        "evidenceSnippets": evidence,
        "provider": "local_nlp",
        "model": "sio-hybrid-nlp-v1",
    }
