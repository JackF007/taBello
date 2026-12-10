import type { Config } from 'tailwindcss';
import tailwindcssAnimate from 'tailwindcss-animate';

// The theme's colors are CSS variables, set in src/renderer/src/index.css.
const color = (name: string) => ({ DEFAULT: `hsl(var(--${name}))`, foreground: `hsl(var(--${name}-foreground))` });

export default {
  content: ['./src/renderer/index.html', './src/renderer/src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        border: 'hsl(var(--border))',
        input: 'hsl(var(--input))',
        ring: 'hsl(var(--ring))',
        background: 'hsl(var(--background))',
        foreground: 'hsl(var(--foreground))',
        primary: color('primary'),
        secondary: color('secondary'),
        destructive: color('destructive'),
        muted: color('muted'),
        accent: color('accent'),
        popover: color('popover'),
        card: color('card'),
        // Guitar Hero's fret colors, one per string.
        gh: {
          green: 'var(--gh-green)',
          red: 'var(--gh-red)',
          yellow: 'var(--gh-yellow)',
          blue: 'var(--gh-blue)',
          orange: 'var(--gh-orange)',
          purple: 'var(--gh-purple)',
        },
      },
      fontFamily: {
        display: ['"Russo One"', '"Inter Variable"', 'sans-serif'],
      },
      borderRadius: {
        lg: 'var(--radius)',
        md: 'calc(var(--radius) - 2px)',
        sm: 'calc(var(--radius) - 4px)',
      },
      keyframes: {
        'rise-in': {
          '0%': { opacity: '0', transform: 'translateY(14px) scale(0.98)' },
          '100%': { opacity: '1', transform: 'translateY(0) scale(1)' },
        },
      },
      animation: {
        'rise-in': 'rise-in 0.5s cubic-bezier(0.16, 1, 0.3, 1) both',
      },
    },
  },
  plugins: [tailwindcssAnimate],
} satisfies Config;
