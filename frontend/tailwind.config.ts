import type { Config } from 'tailwindcss';

const config: Config = {
  darkMode: ['class'],
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--font-dm-sans)', 'sans-serif'],
        display: ['var(--font-space-grotesk)', 'sans-serif'],
      },
      colors: {
        background: '#41181d',
        surface: '#260e11',
        card: '#2a1013',
        border: '#4d2227',
        accent: '#ec5f63',
        'accent-foreground': '#ffffff',
        cream: '#f4e59e',
        lavender: '#9281f2',
        muted: '#b5868b',
      },
    },
  },
  plugins: [],
};

export default config;
