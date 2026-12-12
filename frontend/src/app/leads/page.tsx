'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { AppShell } from '@/components/AppShell';
import { useToast } from '@/components/ToastProvider';
import { Badge, Button, Card, EmptyState, ErrorBanner, LoadingPanel, Select } from '@/components/ui/primitives';
import { apiFetch } from '@/lib/api';

interface Lead {
  id: string; leadIntent: string; leadScore: number; reason: string; matchedKeywords: string[];
  suggestedResponseTopic: string | null; status: string; campaignId: string | null;
  campaign?: { id: string; name: string } | null;
  comment: { text: string; metadata?: { author?: string; username?: string } | null };
  content: { platform: string; postUrl: string; text: string; publishedAt: string; aiAnalysis?: { primaryTopic?: { name: string } | null } | null };
}
interface Campaign { id: string; name: string }

export default function LeadsPage() {
  const { toast } = useToast();
  const [leads, setLeads] = useState<Lead[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [campaignByLead, setCampaignByLead] = useState<Record<string, string>>({});
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const [leadRes, campaignRes] = await Promise.all([
        apiFetch<{ leads: Lead[] }>('/api/leads'),
        apiFetch<{ campaigns: Campaign[] }>('/api/campaigns'),
      ]);
      setLeads(leadRes.leads); setCampaigns(campaignRes.campaigns);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not load comment leads.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function act(lead: Lead, action: 'QUALIFY' | 'DISMISS' | 'LINK_CAMPAIGN') {
    setBusy(lead.id);
    try {
      const campaignId = campaignByLead[lead.id] || lead.campaignId;
      await apiFetch(`/api/leads/${lead.id}`, { method: 'PATCH', body: JSON.stringify(action === 'LINK_CAMPAIGN' ? { action, campaignId } : { action }) });
      toast(action === 'LINK_CAMPAIGN' ? 'Campaign link saved. No messages were sent.' : `Signal ${action.toLowerCase()}d and recorded for review.`, 'success');
      await load();
    } catch (err) { toast(err instanceof Error ? err.message : 'Lead review failed.', 'error'); }
    finally { setBusy(null); }
  }

  return <AppShell title="Comment Leads">
    <div className="mb-6">
      <h1 className="font-display text-3xl font-bold tracking-tight text-white">Comment Leads</h1>
      <p className="mt-1 text-xs text-muted">
        High-intent inquiries detected from collected comments (available where Agent Reach supports comment/reply extraction, such as Reddit &amp; X).
      </p>
    </div>
    {loading ? <LoadingPanel /> : error ? <ErrorBanner message={error} onRetry={load} /> : leads.length === 0 ?
      <EmptyState title="No comment leads yet" description="Inquiries detected from collected Reddit or X comments will appear here once AI analysis processes them. Instagram and LinkedIn comments are unsupported by Agent Reach." /> :
      <div className="space-y-4">{leads.map((lead) => {
        const author = lead.comment.metadata?.author || lead.comment.metadata?.username;
        return <Card key={lead.id}>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={lead.leadIntent === 'HIGH_INTENT_BUYER' ? 'success' : 'info'}>{lead.leadIntent.replaceAll('_', ' ')}</Badge>
            <Badge>{Math.round(lead.leadScore * 100)}% match</Badge><Badge>{lead.status}</Badge>
            {lead.campaign && <Badge tone="success">{lead.campaign.name}</Badge>}
          </div>
          <blockquote className="mt-4 border-l-2 border-accent pl-3.5 text-sm text-white">{lead.comment.text}</blockquote>
          <div className="mt-2 text-xs text-muted">{author ? `@${author.replace(/^@/, '')} · ` : ''}{lead.reason}</div>
          <div className="mt-2.5 flex flex-wrap gap-1.5">{lead.matchedKeywords.map((word) => <Badge key={word}>{word}</Badge>)}{lead.suggestedResponseTopic && <Badge tone="warning">Topic: {lead.suggestedResponseTopic}</Badge>}</div>
          <div className="mt-4 rounded-2xl border border-white/[0.06] bg-[#1e0b0e] p-3.5 text-xs text-[#f2d7da]"><span className="text-muted">Post{lead.content.aiAnalysis?.primaryTopic?.name ? ` · ${lead.content.aiAnalysis.primaryTopic.name}` : ''}: </span>{lead.content.text.slice(0, 420)}{lead.content.text.length > 420 ? '…' : ''}<div className="mt-2"><a className="inline-flex items-center gap-1 font-medium text-cream hover:underline" href={lead.content.postUrl} target="_blank" rel="noreferrer">Open post <ExternalLink className="h-3 w-3" /></a></div></div>
          {lead.status === 'NEW' && <div className="mt-4 flex gap-2"><Button size="sm" variant="white" loading={busy === lead.id} onClick={() => void act(lead, 'QUALIFY')}>Qualify</Button><Button size="sm" variant="outline" disabled={busy === lead.id} onClick={() => void act(lead, 'DISMISS')}>Dismiss</Button></div>}
          {lead.status === 'QUALIFIED' && <div className="mt-4 flex flex-wrap items-center gap-2"><Select className="max-w-xs" value={campaignByLead[lead.id] || lead.campaignId || ''} onChange={(e) => setCampaignByLead((old) => ({ ...old, [lead.id]: e.target.value }))}><option value="">Choose campaign</option>{campaigns.map((campaign) => <option key={campaign.id} value={campaign.id}>{campaign.name}</option>)}</Select><Button size="sm" variant="white" loading={busy === lead.id} disabled={!campaignByLead[lead.id] && !lead.campaignId} onClick={() => void act(lead, 'LINK_CAMPAIGN')}>Link to Campaign</Button></div>}
        </Card>;
      })}</div>}
  </AppShell>;
}
