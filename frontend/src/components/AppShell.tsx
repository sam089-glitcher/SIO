'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  BarChart3,
  Bell,
  Brain,
  Home,
  Inbox,
  ListChecks,
  LogOut,
  Megaphone,
  Menu,
  MessageCircle,
  Plug,
  Plus,
  Radar,
  Search,
  Settings,
  X,
} from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useAuth } from './AuthProvider';
import { LoadingPanel } from './ui/primitives';

const NAV_ITEMS = [
  { href: '/', label: 'Search Engine', icon: Search },
  { href: '/overview', label: 'Overview', icon: Home },
  { href: '/tasks', label: 'Tasks', icon: ListChecks },
  { href: '/platforms', label: 'Platforms', icon: Plug },
  { href: '/discovery', label: 'Discovery', icon: Radar },
  { href: '/leads', label: 'Leads', icon: MessageCircle },
  { href: '/intelligence', label: 'Intelligence', icon: Brain },
  { href: '/review', label: 'Review', icon: Inbox },
  { href: '/campaigns', label: 'Campaigns', icon: Megaphone },
  { href: '/analytics', label: 'Analytics', icon: BarChart3 },
  { href: '/settings', label: 'Settings', icon: Settings },
];

interface PlatformMini {
  platform: string;
  loginStatus?: string;
  sessionStatus?: string;
}

interface NotificationItem {
  id: string;
  title: string;
  message: string;
  severity: string;
  readAt: string | null;
}

function getGreeting(): string {
  const h = new Date().getHours();
  if (h < 12) return 'Good morning,';
  if (h < 17) return 'Good afternoon,';
  return 'Good evening,';
}

export function AppShell({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, organisation, loading, logout } = useAuth();
  const [platforms, setPlatforms] = useState<PlatformMini[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [showNotifs, setShowNotifs] = useState(false);
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [quickSearch, setQuickSearch] = useState('');

  useEffect(() => {
    if (!user) return;
    apiFetch<{ platforms: PlatformMini[] }>('/api/platforms')
      .then((res) => setPlatforms(res.platforms))
      .catch(() => {});
    apiFetch<{ notifications: NotificationItem[] }>('/api/notifications')
      .then((res) => setNotifications(res.notifications))
      .catch(() => {});
  }, [user, pathname]);

  if (loading || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-6">
        <LoadingPanel label="Loading your workspace..." />
      </div>
    );
  }

  const unreadCount = notifications.filter((n) => !n.readAt).length;
  const activePlatforms = platforms.filter(
    (p) => p.loginStatus === 'LOGGED_IN' && p.sessionStatus === 'ACTIVE'
  ).length;
  const initials = user.fullName
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  const displayName = user.fullName.split(' ')[0] || user.fullName;

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    const q = quickSearch.trim();
    router.push(q ? `/?q=${encodeURIComponent(q)}` : '/');
  }

  return (
    <div className="min-h-screen bg-background text-[#fff6f6]">
      {/* Compact Desktop Icon Rail */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[78px] flex-col items-center border-r border-white/[0.06] bg-surface/95 py-6 md:flex">
        <Link
          href="/"
          className="mb-7 grid h-11 w-11 place-items-center rounded-2xl bg-white/[0.07] font-display text-lg font-extrabold tracking-tighter text-white transition hover:bg-white/15"
          title="Social Intelligence OS"
        >
          SI
        </Link>

        <nav className="flex flex-1 flex-col items-center gap-2">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active =
              item.href === '/' ? pathname === '/' : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={cn(
                  'group relative grid h-10 w-10 place-items-center rounded-2xl transition-all',
                  active
                    ? 'bg-accent text-white shadow-lg shadow-[#ec5f63]/35'
                    : 'text-[#a8777c] hover:bg-white/[0.08] hover:text-white'
                )}
                aria-label={item.label}
              >
                <Icon className="h-[18px] w-[18px]" />
                <span className="pointer-events-none absolute left-14 z-50 whitespace-nowrap rounded-full border border-white/10 bg-[#250d10] px-3 py-1 text-[11px] font-medium text-white opacity-0 shadow-xl transition-opacity group-hover:opacity-100">
                  {item.label}
                </span>
              </Link>
            );
          })}
        </nav>

        <Link
          href="/tasks?create=1"
          className="mt-4 grid h-10 w-10 place-items-center rounded-full border border-dashed border-white/25 text-white transition hover:border-accent hover:bg-accent"
          title="New Monitoring Task"
        >
          <Plus className="h-4 w-4" />
        </Link>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div
            className="fixed inset-0 bg-black/70 backdrop-blur-sm"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative z-10 flex w-64 flex-col bg-surface p-5 shadow-2xl">
            <div className="mb-6 flex items-center justify-between">
              <span className="font-display text-base font-bold text-white">signalOS</span>
              <button
                onClick={() => setMobileMenuOpen(false)}
                className="rounded-full p-1.5 text-muted hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <nav className="flex-1 space-y-1.5 overflow-y-auto">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active =
                  item.href === '/' ? pathname === '/' : pathname.startsWith(item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => setMobileMenuOpen(false)}
                    className={cn(
                      'flex items-center gap-3 rounded-2xl px-3.5 py-2.5 text-xs font-medium transition',
                      active
                        ? 'bg-accent text-white'
                        : 'text-[#d8b4b7] hover:bg-white/[0.06] hover:text-white'
                    )}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </nav>
            <button
              onClick={logout}
              className="mt-4 flex items-center gap-2 rounded-2xl bg-white/[0.06] px-3.5 py-2.5 text-xs text-[#ffb4be] hover:bg-white/10"
            >
              <LogOut className="h-4 w-4" /> Sign Out
            </button>
          </div>
        </div>
      )}

      {/* Main Content Container */}
      <div className="flex min-h-screen flex-col md:ml-[78px]">
        <header className="sticky top-0 z-20 flex h-20 items-center justify-between gap-4 bg-background/80 px-5 backdrop-blur-md lg:px-9">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setMobileMenuOpen(true)}
              className="grid h-9 w-9 place-items-center rounded-full bg-card text-white md:hidden"
              aria-label="Open menu"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div>
              <div className="flex items-center gap-1.5 text-sm">
                <span className="text-muted">{getGreeting()}</span>
                <span className="font-display font-bold tracking-wide text-white uppercase">
                  {displayName}
                </span>
              </div>
              {pathname !== '/' && (
                <div className="text-[11px] text-muted">{title}</div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-3">
            <form onSubmit={handleSearchSubmit} className="relative hidden sm:block">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <input
                type="search"
                value={quickSearch}
                onChange={(e) => setQuickSearch(e.target.value)}
                placeholder="Search posts or #tags..."
                className="w-56 rounded-full border border-white/[0.07] bg-card/90 py-2 pl-9 pr-4 text-xs text-white placeholder:text-muted focus:border-accent focus:outline-none lg:w-72"
              />
            </form>

            <Link
              href="/platforms"
              className="hidden items-center gap-2 rounded-full border border-white/[0.07] bg-card/90 px-3.5 py-2 text-[11px] font-medium text-[#f2d7da] transition hover:border-white/20 md:inline-flex"
              title="Connected platforms"
            >
              <span
                className={cn(
                  'h-2 w-2 rounded-full',
                  activePlatforms > 0 ? 'bg-[#98eab0]' : 'bg-accent'
                )}
              />
              <span>{activePlatforms}/4 Live</span>
            </Link>

            <div className="relative">
              <button
                onClick={() => {
                  setShowNotifs((s) => !s);
                  setShowProfileMenu(false);
                }}
                className="relative grid h-10 w-10 place-items-center rounded-full border border-white/[0.07] bg-card/90 text-[#f5d5d8] transition hover:bg-card hover:text-white"
                title="Notifications"
              >
                <Bell className="h-4 w-4" />
                {unreadCount > 0 && (
                  <span className="absolute right-2 top-2 h-2 w-2 rounded-full bg-accent ring-2 ring-card" />
                )}
              </button>

              {showNotifs && (
                <div className="absolute right-0 top-12 z-40 w-80 rounded-[22px] border border-white/10 bg-[#270e12] p-3.5 shadow-2xl">
                  <div className="mb-2.5 flex items-center justify-between px-1">
                    <span className="text-xs font-semibold text-white">Notifications</span>
                    <button
                      className="text-[11px] text-muted hover:text-white"
                      onClick={() => setShowNotifs(false)}
                    >
                      Close
                    </button>
                  </div>
                  {notifications.length === 0 ? (
                    <div className="py-6 text-center text-[11px] text-muted">
                      All clear — no alerts right now.
                    </div>
                  ) : (
                    <div className="max-h-72 space-y-2 overflow-y-auto">
                      {notifications.slice(0, 8).map((n) => (
                        <div
                          key={n.id}
                          className="rounded-2xl border border-white/[0.06] bg-[#1e0b0e] p-3 text-[11px]"
                        >
                          <div className="font-semibold text-white">{n.title}</div>
                          <p className="mt-0.5 text-muted">{n.message}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="relative">
              <button
                onClick={() => {
                  setShowProfileMenu((s) => !s);
                  setShowNotifs(false);
                }}
                className="grid h-10 w-10 place-items-center rounded-full border-2 border-white/15 bg-gradient-to-br from-[#f4e59e] to-[#ec5f63] text-xs font-bold text-[#240d10] shadow-md transition hover:scale-105"
                title={user.fullName}
              >
                {initials}
              </button>

              {showProfileMenu && (
                <div className="absolute right-0 top-12 z-40 w-64 rounded-[22px] border border-white/10 bg-[#270e12] p-4 shadow-2xl">
                  <div className="text-xs font-semibold text-white">{user.fullName}</div>
                  <div className="truncate text-[11px] text-muted">{user.email}</div>
                  <div className="mt-2 inline-flex rounded-full bg-white/[0.08] px-2.5 py-0.5 text-[10px] text-cream">
                    {organisation?.name || 'Workspace'} · {user.role}
                  </div>
                  <div className="mt-3 border-t border-white/10 pt-3">
                    <Link
                      href="/settings"
                      onClick={() => setShowProfileMenu(false)}
                      className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs text-[#f5d5d8] hover:bg-white/[0.07]"
                    >
                      <Settings className="h-3.5 w-3.5" /> Workspace Settings
                    </Link>
                    <button
                      onClick={logout}
                      className="mt-1 flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs text-[#ff9aa6] hover:bg-white/[0.07]"
                    >
                      <LogOut className="h-3.5 w-3.5" /> Sign Out
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1380px] flex-1 px-5 pb-10 pt-2 lg:px-9">
          {children}
        </main>
      </div>
    </div>
  );
}
