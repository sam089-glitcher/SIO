'use client';

import React, { createContext, useCallback, useContext, useState } from 'react';
import { CheckCircle2, Info, X, XCircle } from 'lucide-react';

interface ToastItem {
  id: string;
  message: string;
  type: 'success' | 'error' | 'info';
}

interface ToastContextValue {
  toast: (message: string, type?: ToastItem['type']) => void;
}

const ToastContext = createContext<ToastContextValue>({ toast: () => {} });

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const toast = useCallback((message: string, type: ToastItem['type'] = 'info') => {
    const id = Math.random().toString(36).slice(2);
    setItems((prev) => [...prev, { id, message, type }]);
    setTimeout(() => {
      setItems((prev) => prev.filter((item) => item.id !== id));
    }, 4000);
  }, []);

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      <div className="fixed bottom-5 right-5 z-50 flex max-w-sm flex-col gap-2">
        {items.map((item) => (
          <div
            key={item.id}
            className={`flex items-center gap-2.5 rounded-2xl border px-4 py-3 text-xs shadow-xl backdrop-blur ${
              item.type === 'error'
                ? 'border-[#8b2c39] bg-[#4c171f]/95 text-[#ffd4da]'
                : item.type === 'success'
                ? 'border-[#486c51] bg-[#1f3325]/95 text-[#c8f5d0]'
                : 'border-white/10 bg-[#2a1013]/95 text-[#fff4f4]'
            }`}
          >
            {item.type === 'error' ? (
              <XCircle className="h-4 w-4 shrink-0 text-[#ff8f9c]" />
            ) : item.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-[#9ce8aa]" />
            ) : (
              <Info className="h-4 w-4 shrink-0 text-cream" />
            )}
            <span className="flex-1">{item.message}</span>
            <button
              onClick={() => setItems((prev) => prev.filter((i) => i.id !== item.id))}
              className="text-muted hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}
