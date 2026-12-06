'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ExternalLink, Megaphone, Plus, Users } from 'lucide-react';
import { AppShell } from '@/components/AppShell';
import { useToast } from '@/components/ToastProvider';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  Input,
  LoadingPanel,
  Textarea,
} from '@/components/ui/primitives';
import { apiFetch } from '@/lib/api';

interface CampaignItem {
  id: string;
  name: string;
  objective: string;
  targetTopic: string;
  status: string;
  landingPage?: {
    slug: string;
    headline: string;
    visitCount: number;
    isPublished: boolean;
  } | null;
  _count: { consentRecords: number };
}

export default function CampaignsPage() {
  const { toast } = useToast();
  const [campaigns, setCampaigns] = useState<CampaignItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showCreate, setShowCreate] = useState(false);

  const [name, setName] = useState('');
  const [objective, setObjective] = useState('');
  const [targetTopic, setTargetTopic] = useState('');
  const [educationalContent, setEducationalContent] = useState('');
  const [slug, setSlug] = useState('');
  const [headline, setHeadline] = useState('');
  const [description, setDescription] = useState('');
  const [consentText, setConsentText] = useState(
    'I voluntarily consent to share my email address to receive verified educational resources on this topic. I understand I can withdraw consent or request erasure at any time.'
  );
  const [isPublished, setIsPublished] = useState(true);
  const [saving, setSaving] = useState(false);

  const loadCampaigns = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<{ campaigns: CampaignItem[] }>('/api/campaigns');
      setCampaigns(res.campaigns);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load campaigns.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCampaigns();
  }, [loadCampaigns]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await apiFetch('/api/campaigns', {
        method: 'POST',
        body: JSON.stringify({
          name,
          objective,
          targetTopic,
          educationalContent,
          slug: slug.toLowerCase().replace(/[^a-z0-9-]/g, '-'),
          headline,
          description,
          consentText,
          isPublished,
        }),
      });
      toast('Educational awareness campaign created.', 'success');
      setShowCreate(false);
      await loadCampaigns();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to create campaign.', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function togglePublish(c: CampaignItem) {
    try {
      const nextPub = !(c.landingPage?.isPublished ?? false);
      await apiFetch(`/api/campaigns/${c.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: nextPub ? 'ACTIVE' : 'PAUSED',
          isPublished: nextPub,
        }),
      });
      toast(nextPub ? 'Campaign landing page published.' : 'Campaign paused.', 'success');
      await loadCampaigns();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Update failed.', 'error');
    }
  }

  return (
    <AppShell title="Campaigns">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-bold tracking-tight text-white">
            Campaigns
          </h1>
          <p className="mt-1 text-xs text-muted">
            Publish public opt-in resource pages with explicit DPDPA consent records.
          </p>
        </div>
        <Button variant="white" onClick={() => setShowCreate(true)}>
          <Plus className="h-3.5 w-3.5" /> New Campaign
        </Button>
      </div>

      {loading ? (
        <LoadingPanel />
      ) : error ? (
        <ErrorBanner message={error} onRetry={loadCampaigns} />
      ) : campaigns.length === 0 ? (
        <EmptyState
          title="No awareness campaigns created yet"
          description="Create an educational campaign with a voluntary registration landing page and consent tracking."
          action={
            <Button onClick={() => setShowCreate(true)}>
              <Megaphone className="h-3.5 w-3.5" /> Create Campaign
            </Button>
          }
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {campaigns.map((c) => (
            <Card key={c.id} className="flex flex-col justify-between">
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-display text-base font-semibold text-white">{c.name}</h3>
                    <div className="text-[11px] text-cream">Topic: {c.targetTopic}</div>
                  </div>
                  <Badge tone={c.status === 'ACTIVE' ? 'success' : 'default'}>
                    {c.status}
                  </Badge>
                </div>
                <p className="mt-2.5 text-xs leading-relaxed text-[#f2d7da]">{c.objective}</p>

                <div className="mt-4 grid grid-cols-2 gap-2.5">
                  <div className="rounded-2xl border border-white/[0.07] bg-[#1e0b0e] p-3.5">
                    <div className="text-[10px] text-muted">Page Visits</div>
                    <div className="mt-1 font-display text-lg font-bold text-white">
                      {c.landingPage?.visitCount ?? 0}
                    </div>
                  </div>
                  <div className="rounded-2xl border border-white/[0.07] bg-[#1e0b0e] p-3.5">
                    <div className="flex items-center gap-1 text-[10px] text-muted">
                      <Users className="h-3 w-3" /> Opt-Ins
                    </div>
                    <div className="mt-1 font-display text-lg font-bold text-cream">
                      {c._count.consentRecords}
                    </div>
                  </div>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-white/[0.07] pt-3">
                <Button size="sm" variant="outline" onClick={() => togglePublish(c)}>
                  {c.landingPage?.isPublished ? 'Pause Campaign' : 'Publish Campaign'}
                </Button>
                {c.landingPage && (
                  <Link
                    href={`/c/${c.landingPage.slug}`}
                    target="_blank"
                    className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-cream hover:underline"
                  >
                    Open Public Page <ExternalLink className="h-3 w-3" />
                  </Link>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}

      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#180709]/80 p-4 backdrop-blur-sm">
          <Card className="max-h-[90vh] w-full max-w-xl overflow-y-auto p-6">
            <h2 className="font-display text-lg font-semibold text-white">
              Create Awareness Campaign
            </h2>
            <form onSubmit={handleCreate} className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs text-[#f2d7da]">Campaign Name</label>
                <Input
                  required
                  placeholder="Mental Health Literacy Guide 2026"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-[#f2d7da]">Target Topic</label>
                <Input
                  required
                  placeholder="Mental Health Literacy & Support"
                  value={targetTopic}
                  onChange={(e) => setTargetTopic(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-[#f2d7da]">Campaign Objective</label>
                <Textarea
                  required
                  rows={2}
                  placeholder="Provide clear, evidence-based community guides without unsolicited outreach."
                  value={objective}
                  onChange={(e) => setObjective(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-[#f2d7da]">
                  Educational Resource Content
                </label>
                <Textarea
                  required
                  rows={3}
                  placeholder="Key verified guides, helpline directories, and caregiver resources..."
                  value={educationalContent}
                  onChange={(e) => setEducationalContent(e.target.value)}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs text-[#f2d7da]">Public URL Slug</label>
                  <Input
                    required
                    placeholder="health-literacy-guide"
                    value={slug}
                    onChange={(e) => setSlug(e.target.value)}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[#f2d7da]">Landing Headline</label>
                  <Input
                    required
                    placeholder="Verified Health Literacy Resources"
                    value={headline}
                    onChange={(e) => setHeadline(e.target.value)}
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs text-[#f2d7da]">Landing Description</label>
                <Textarea
                  required
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-[#f2d7da]">
                  Explicit DPDPA Consent Text
                </label>
                <Textarea
                  required
                  rows={2}
                  value={consentText}
                  onChange={(e) => setConsentText(e.target.value)}
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-[#f2d7da]">
                <input
                  type="checkbox"
                  checked={isPublished}
                  onChange={(e) => setIsPublished(e.target.checked)}
                />
                Publish landing page immediately
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setShowCreate(false)}>
                  Cancel
                </Button>
                <Button type="submit" loading={saving}>
                  Create Campaign
                </Button>
              </div>
            </form>
          </Card>
        </div>
      )}
    </AppShell>
  );
}
