'use client';

import React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { AlertTriangle, Inbox, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 rounded-full text-xs font-semibold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:pointer-events-none disabled:opacity-50',
  {
    variants: {
      variant: {
        primary:
          'bg-accent text-accent-foreground hover:bg-[#f16d71] shadow-md shadow-[#ec5f63]/20 border border-transparent',
        white:
          'bg-white text-[#240d10] hover:bg-[#ffecec] shadow-sm border border-transparent',
        outline:
          'bg-white/[0.04] text-[#fce8e9] border border-white/15 hover:bg-white/[0.1]',
        subtle:
          'bg-[#361519] text-[#f5d5d8] border border-white/[0.08] hover:bg-[#431b20]',
        danger:
          'bg-[#5a1b24] text-[#ffb6be] border border-[#8e2d3b] hover:bg-[#70222d]',
        ghost:
          'bg-transparent text-[#c8969b] hover:text-white hover:bg-white/[0.07]',
      },
      size: {
        sm: 'h-8 px-3.5 text-[11px]',
        md: 'h-9 px-4 text-xs',
        lg: 'h-10 px-5 text-sm',
      },
    },
    defaultVariants: {
      variant: 'primary',
      size: 'md',
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  loading?: boolean;
}

export function Button({
  className,
  variant,
  size,
  loading,
  children,
  disabled,
  ...props
}: ButtonProps) {
  return (
    <button
      className={cn(buttonVariants({ variant, size, className }))}
      disabled={disabled || loading}
      {...props}
    >
      {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
      {children}
    </button>
  );
}

export function Card({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'rounded-[24px] border border-white/[0.07] bg-[#290f13]/90 p-5 shadow-lg shadow-black/20',
        className
      )}
      {...props}
    />
  );
}

export function Badge({
  tone = 'default',
  className,
  children,
}: {
  tone?: 'default' | 'success' | 'warning' | 'danger' | 'info';
  className?: string;
  children: React.ReactNode;
}) {
  const styles = {
    default: 'bg-white/[0.08] text-[#f2d7da] border-transparent',
    success: 'bg-[#2a3f30]/80 text-[#b8f0c0] border-[#42664b]',
    warning: 'bg-[#4f3a23]/80 text-[#f5e59c] border-[#735531]',
    danger: 'bg-[#5c1e27]/85 text-[#ffb4be] border-[#8b2c39]',
    info: 'bg-[#362952]/80 text-[#c9bfff] border-[#533f7d]',
  }[tone];

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10px] font-medium whitespace-nowrap',
        styles,
        className
      )}
    >
      {children}
    </span>
  );
}

export function Input({
  className,
  ...props
}: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        'w-full rounded-2xl border border-white/10 bg-[#1e0b0e] px-3.5 py-2.5 text-xs text-[#fff6f6] placeholder:text-[#9c6f74] focus:border-accent focus:outline-none',
        className
      )}
      {...props}
    />
  );
}

export function Textarea({
  className,
  ...props
}: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={cn(
        'w-full rounded-2xl border border-white/10 bg-[#1e0b0e] px-3.5 py-2.5 text-xs text-[#fff6f6] placeholder:text-[#9c6f74] focus:border-accent focus:outline-none',
        className
      )}
      {...props}
    />
  );
}

export function Select({
  className,
  children,
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        'w-full rounded-2xl border border-white/10 bg-[#1e0b0e] px-3.5 py-2.5 text-xs text-[#fff6f6] focus:border-accent focus:outline-none',
        className
      )}
      {...props}
    >
      {children}
    </select>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-[24px] border border-dashed border-white/15 bg-[#290f13]/80 px-6 py-14 text-center">
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-white/[0.08] text-cream">
        <Inbox className="h-5 w-5" />
      </div>
      <h3 className="font-display text-base font-semibold text-white">{title}</h3>
      <p className="mt-1.5 max-w-md text-xs leading-relaxed text-muted">{description}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function ErrorBanner({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-[20px] border border-[#8b2c39] bg-[#4a161e] p-4 text-xs text-[#ffd2d8]">
      <div className="flex items-center gap-2.5">
        <AlertTriangle className="h-4 w-4 shrink-0 text-[#ff8f9c]" />
        <span>{message}</span>
      </div>
      {onRetry && (
        <Button variant="white" size="sm" onClick={onRetry}>
          Retry
        </Button>
      )}
    </div>
  );
}

export function LoadingPanel({ label = 'Loading workspace...' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-3 rounded-[24px] border border-white/[0.07] bg-[#290f13]/80 py-16 text-xs text-muted">
      <Loader2 className="h-4 w-4 animate-spin text-accent" />
      <span>{label}</span>
    </div>
  );
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  danger = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#180709]/80 p-4 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-[26px] border border-white/10 bg-[#2a1013] p-6 shadow-2xl">
        <h3 className="font-display text-base font-semibold text-white">{title}</h3>
        <p className="mt-2 text-xs leading-relaxed text-muted">{description}</p>
        <div className="mt-6 flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} size="sm" onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
