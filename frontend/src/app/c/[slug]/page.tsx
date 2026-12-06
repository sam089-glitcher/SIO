'use client';

import React, { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { CheckCircle2, ShieldCheck } from 'lucide-react';
import { Button, Card, ErrorBanner, Input, LoadingPanel } from '@/components/ui/primitives';
import { apiFetch } from '@/lib/api';

interface PublicLandingData {
  slug: string;
  headline: string;
  description: string;
  consentText: string;
  privacyNoticeUrl: string | null;
  campaign: {
    name: string;
    objective: string;
    targetTopic: string;
    educationalContent: string;
    organisation: { name: string };
  };
}

export default function PublicCampaignLandingPage() {
  const params = useParams<{ slug: string }>();
  const [page, setPage] = useState<PublicLandingData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [displayName, setDisplayName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [consentGiven, setConsentGiven] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    if (!params?.slug) return;
    apiFetch<{ landingPage: PublicLandingData }>(`/api/public/campaigns/${params.slug}`)
      .then((res) => setPage(res.landingPage))
      .catch((err) => setError(err instanceof Error ? err.message : 'Campaign not found.'))
      .finally(() => setLoading(false));
  }, [params?.slug]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!consentGiven) return;
    setSubmitting(true);
    setError('');
    try {
      await apiFetch(`/api/public/campaigns/${params.slug}/register`, {
        method: 'POST',
        body: JSON.stringify({
          displayName: displayName || undefined,
          contactEmail,
          consentGiven: true,
          consentVersion: '1.0',
          purposeAgreed: page?.consentText || 'Voluntary educational resource updates',
          preferredTopics: page?.campaign.targetTopic ? [page.campaign.targetTopic] : [],
        }),
      });
      setSubmitted(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-background px-4 py-12 text-[#fff6f6]">
      <div className="mx-auto max-w-2xl">
        {loading ? (
          <LoadingPanel label="Loading educational resource..." />
        ) : error && !page ? (
          <ErrorBanner message={error} />
        ) : page ? (
          <Card className="p-8">
            <div className="text-[10px] font-bold uppercase tracking-[1.6px] text-cream">
              {page.campaign.organisation.name} · {page.campaign.targetTopic}
            </div>
            <h1 className="mt-2 font-display text-3xl font-bold tracking-tight text-white">
              {page.headline}
            </h1>
            <p className="mt-3 text-sm leading-relaxed text-[#f2d7da]">{page.description}</p>

            <div className="mt-6 rounded-2xl border border-white/[0.08] bg-[#1e0b0e] p-5">
              <h2 className="font-display text-sm font-semibold text-white">
                Educational Resource Summary
              </h2>
              <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-[#f2d7da]">
                {page.campaign.educationalContent}
              </p>
            </div>

            {submitted ? (
              <div className="mt-6 flex items-start gap-3 rounded-2xl border border-[#42664b] bg-[#1f3325]/90 p-5">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[#9ce8aa]" />
                <div>
                  <div className="text-sm font-semibold text-white">
                    Voluntary Registration Recorded
                  </div>
                  <p className="mt-1 text-xs text-[#c8f5d0]">
                    Your explicit consent has been recorded. You may withdraw consent or request
                    erasure at any time.
                  </p>
                </div>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="mt-6 space-y-4 border-t border-white/10 pt-6">
                <div className="flex items-center gap-2 text-xs font-semibold text-white">
                  <ShieldCheck className="h-4 w-4 text-cream" />
                  Voluntary Resource Registration (Consent-Based)
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[#f2d7da]">
                    Name (optional)
                  </label>
                  <Input
                    placeholder="Your preferred name"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[#f2d7da]">
                    Email Address (required)
                  </label>
                  <Input
                    type="email"
                    required
                    placeholder="you@example.org"
                    value={contactEmail}
                    onChange={(e) => setContactEmail(e.target.value)}
                  />
                </div>
                <label className="flex items-start gap-2.5 rounded-2xl border border-white/[0.08] bg-[#1e0b0e] p-3.5 text-xs text-[#f2d7da]">
                  <input
                    type="checkbox"
                    required
                    checked={consentGiven}
                    onChange={(e) => setConsentGiven(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>{page.consentText}</span>
                </label>
                {error && <ErrorBanner message={error} />}
                <Button type="submit" variant="white" loading={submitting} disabled={!consentGiven}>
                  Register Voluntarily
                </Button>
              </form>
            )}
          </Card>
        ) : null}
      </div>
    </div>
  );
}
