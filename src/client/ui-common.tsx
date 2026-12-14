import React, { useEffect, useState } from 'react';
import { type Settings } from './settings';

interface PasswordInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> {
  id: string;
}

export function PasswordInput({ id, style, ...rest }: PasswordInputProps) {
  const [visible, setVisible] = useState(false);

  return (
    <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
      <input
        id={id}
        type={visible ? 'text' : 'password'}
        {...rest}
        style={{
          width: '100%',
          paddingRight: '2.5rem',
          boxSizing: 'border-box',
          ...style,
        }}
      />
      <button
        type="button"
        aria-label={visible ? 'Hide password' : 'Show password'}
        aria-pressed={visible}
        title={visible ? 'Hide password' : 'Show password'}
        onClick={() => setVisible((prev) => !prev)}
        style={{
          position: 'absolute',
          right: '0.45rem',
          top: '50%',
          transform: 'translateY(-50%)',
          background: 'transparent',
          border: 'none',
          padding: '0.2rem 0.35rem',
          cursor: 'pointer',
          color: 'inherit',
          opacity: 0.8,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          lineHeight: 1,
        }}
      >
        {visible ? (
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M17.94 17.94A10.94 10.94 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
            <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
            <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
            <line x1="1" y1="1" x2="23" y2="23" />
          </svg>
        ) : (
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        )}
      </button>
    </div>
  );
}

export const lastOf = (path: string) => path.split('/').filter(Boolean).pop() ?? '';

export function useEscape(onEscape: () => void) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onEscape();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onEscape]);
}

/** The two Order choices for each Sort by: the usual direction first, the opposite second. */
export const SORT_ORDER_LABELS: Record<Settings['noteSort'], [string, string]> = {
  title: ['A → Z', 'Z → A'],
  updated: ['Newest first', 'Oldest first'],
  created: ['Newest first', 'Oldest first'],
  size: ['Largest first', 'Smallest first'],
};

export const ANDROID_PRINT_HINT = 'Tick this when you print from an Android phone or tablet, where the print window has no switch to hide the date and site address. The page margin is made inside the page instead. Page numbers are not printed in this mode.';
