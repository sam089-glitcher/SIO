'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Save, Shield, Terminal } from 'lucide-react';
import { AppShell } from '@/components/AppShell';
import { useToast } from '@/components/ToastProvider';
import {
  Badge,
  Button,
  Card,
  ErrorBanner,
  Input,
  LoadingPanel,
  Select,
} from '@/components/ui/primitives';
import { apiFetch } from '@/lib/api';

interface OrgSettings {
  name: string;
  defaultNiche: string;
  retentionDays: number;
  requireHumanApproval: boolean;
  aggregateSensitiveOnly: boolean;
  aiProvider: 'local_nlp' | 'openai' | 'huggingface' | 'local_llm';
  aiModel: string;
  aiEndpoint: string | null;
  hasAiApiKey: boolean;
}

interface LogEntry {
  timestamp: string;
  level: string;
  message: string;
  context?: Record<string, unknown>;
}

export default function SettingsPage() {
  const { toast } = useToast();
  const [settings, setSettings] = useState<OrgSettings | null>(null);
  const [aiApiKey, setAiApiKey] = useState('');
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [services, setServices] = useState<Record<string, boolean>>({});
  const [privacyEmail, setPrivacyEmail] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [sRes, logRes, jobRes] = await Promise.all([
        apiFetch<{ settings: OrgSettings }>('/api/settings'),
        apiFetch<{ logs: LogEntry[] }>('/api/system/logs'),
        apiFetch<{ services: Record<string, boolean> }>('/api/system/jobs'),
      ]);
      setSettings(sRes.settings);
      setLogs(logRes.logs);
      setServices(jobRes.services);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!settings) return;
    setSaving(true);
    try {
      const res = await apiFetch<{ settings: OrgSettings }>('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          name: settings.name,
          defaultNiche: settings.defaultNiche,
          retentionDays: Number(settings.retentionDays),
          requireHumanApproval: settings.requireHumanApproval,
          aggregateSensitiveOnly: settings.aggregateSensitiveOnly,
          aiProvider: settings.aiProvider,
          aiModel: settings.aiModel,
          aiEndpoint: settings.aiEndpoint || null,
          ...(aiApiKey.trim() ? { aiApiKey: aiApiKey.trim() } : {}),
        }),
      });
      setSettings(res.settings);
      setAiApiKey('');
      toast('Organisation & AI settings saved.', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to save settings.', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handlePrivacyAction(mode: 'withdraw' | 'erase') {
    if (!privacyEmail.trim()) return;
    try {
      if (mode === 'withdraw') {
        const res = await apiFetch<{ withdrawnCount: number }>('/api/privacy/withdraw', {
          method: 'POST',
          body: JSON.stringify({ contactEmail: privacyEmail.trim() }),
        });
        toast(`Withdrew consent for ${res.withdrawnCount} record(s).`, 'success');
      } else {
        const res = await apiFetch<{ erasedCount: number }>('/api/privacy/erase', {
          method: 'DELETE',
          body: JSON.stringify({ contactEmail: privacyEmail.trim() }),
        });
        toast(`Erased PII for ${res.erasedCount} consent record(s).`, 'success');
      }
      setPrivacyEmail('');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Privacy action failed.', 'error');
    }
  }

  return (
    <AppShell title="Settings">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-bold tracking-tight text-white">
            Settings
          </h1>
          <p className="mt-1 text-xs text-muted">
            AI provider settings, data retention, privacy requests, and live system logs.
          </p>
        </div>
        <Button variant="white" onClick={loadSettings}>
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </Button>
      </div>

      {loading ? (
        <LoadingPanel />
      ) : error ? (
        <ErrorBanner message={error} onRetry={loadSettings} />
      ) : settings ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <h2 className="font-display text-base font-semibold">
              Organisation & AI Model Configuration
            </h2>
            <form onSubmit={handleSave} className="mt-4 space-y-4">
              <div>
                <label className="mb-1 block text-xs text-[#f2d7da]">Organisation Name</label>
                <Input
                  value={settings.name}
                  onChange={(e) => setSettings({ ...settings, name: e.target.value })}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-[#f2d7da]">Default Niche</label>
                <Input
                  value={settings.defaultNiche}
                  onChange={(e) => setSettings({ ...settings, defaultNiche: e.target.value })}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs text-[#f2d7da]">AI Provider</label>
                  <Select
                    value={settings.aiProvider}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        aiProvider: e.target.value as OrgSettings['aiProvider'],
                      })
                    }
                  >
                    <option value="local_nlp">Local Hybrid NLP (Built-in)</option>
                    <option value="openai">OpenAI API</option>
                    <option value="huggingface">Hugging Face Inference</option>
                    <option value="local_llm">Local Hosted LLM (Ollama / vLLM)</option>
                  </Select>
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[#f2d7da]">Model Identifier</label>
                  <Input
                    value={settings.aiModel}
                    onChange={(e) => setSettings({ ...settings, aiModel: e.target.value })}
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs text-[#f2d7da]">
                  Custom Endpoint (optional, e.g. http://localhost:11434/v1)
                </label>
                <Input
                  value={settings.aiEndpoint || ''}
                  onChange={(e) => setSettings({ ...settings, aiEndpoint: e.target.value })}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-[#f2d7da]">
                  Provider API Key {settings.hasAiApiKey ? '(Encrypted key stored)' : ''}
                </label>
                <Input
                  type="password"
                  placeholder="Enter new key to update (leave blank to keep existing)"
                  value={aiApiKey}
                  onChange={(e) => setAiApiKey(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-[#f2d7da]">
                  Default Data Retention (days)
                </label>
                <Input
                  type="number"
                  min={7}
                  max={730}
                  value={settings.retentionDays}
                  onChange={(e) =>
                    setSettings({ ...settings, retentionDays: Number(e.target.value) })
                  }
                />
              </div>

              <label className="flex items-center justify-between rounded-2xl border border-white/[0.07] bg-[#1e0b0e] p-3.5 text-xs text-[#f2d7da]">
                <span>Require human approval before any public-facing outreach</span>
                <input
                  type="checkbox"
                  checked={settings.requireHumanApproval}
                  onChange={(e) =>
                    setSettings({ ...settings, requireHumanApproval: e.target.checked })
                  }
                />
              </label>
              <label className="flex items-center justify-between rounded-2xl border border-white/[0.07] bg-[#1e0b0e] p-3.5 text-xs text-[#f2d7da]">
                <span>Aggregate sensitive-health topics only (no individual profiling)</span>
                <input
                  type="checkbox"
                  checked={settings.aggregateSensitiveOnly}
                  onChange={(e) =>
                    setSettings({ ...settings, aggregateSensitiveOnly: e.target.checked })
                  }
                />
              </label>

              <Button type="submit" variant="white" loading={saving}>
                <Save className="h-3.5 w-3.5" /> Save Configuration
              </Button>
            </form>
          </Card>

          <div className="space-y-6">
            <Card>
              <div className="flex items-center gap-2">
                <Shield className="h-4 w-4 text-accent" />
                <h2 className="font-display text-base font-semibold">
                  DPDPA Consent Withdrawal & Data Erasure
                </h2>
              </div>
              <p className="mt-1 text-xs text-muted">
                Process individual consent withdrawal or erasure requests on voluntary campaign
                registration records.
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                <Input
                  className="flex-1"
                  type="email"
                  placeholder="requester@example.org"
                  value={privacyEmail}
                  onChange={(e) => setPrivacyEmail(e.target.value)}
                />
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => handlePrivacyAction('withdraw')}
                >
                  Withdraw Consent
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => handlePrivacyAction('erase')}
                >
                  Erase PII
                </Button>
              </div>
            </Card>

            <Card>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Terminal className="h-4 w-4 text-accent" />
                  <h2 className="font-display text-base font-semibold">
                    Service Health & Application Logs
                  </h2>
                </div>
                <div className="flex gap-1.5">
                  <Badge tone={services.postgres ? 'success' : 'danger'}>
                    PG: {services.postgres ? 'Up' : 'Down'}
                  </Badge>
                  <Badge tone={services.redis ? 'success' : 'warning'}>
                    Redis: {services.redis ? 'Up' : 'Offline'}
                  </Badge>
                  <Badge tone={services.aiService ? 'success' : 'warning'}>
                    AI: {services.aiService ? 'Up' : 'Offline'}
                  </Badge>
                </div>
              </div>
              <div className="mt-4 max-h-80 space-y-1.5 overflow-y-auto rounded-2xl border border-white/[0.07] bg-[#1e0b0e] p-3.5 font-mono text-[11px]">
                {logs.length === 0 ? (
                  <div className="text-muted">No recent backend log entries buffered.</div>
                ) : (
                  logs.map((l, idx) => (
                    <div key={idx} className="border-b border-white/[0.06] pb-1.5">
                      <span className="text-muted">{l.timestamp.slice(11, 19)}</span>{' '}
                      <span
                        className={
                          l.level === 'error'
                            ? 'text-[#ff8f9c]'
                            : l.level === 'warn'
                            ? 'text-cream'
                            : 'text-[#9ce8aa]'
                        }
                      >
                        [{l.level.toUpperCase()}]
                      </span>{' '}
                      <span className="text-white">{l.message}</span>
                    </div>
                  ))
                )}
              </div>
            </Card>
          </div>
        </div>
      ) : null}
    </AppShell>
  );
}
