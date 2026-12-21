import { defineTheme } from '@astryxdesign/core/theme';
import { themes, defaultThemeSlug } from '../../astryx-themes.js';

declare module '@astryxdesign/core/Text' {
  interface TextColorMap {
    success: true;
    warning: true;
    error: true;
  }
}

export const benchmarkTheme = defineTheme({
  name: 'benchmark',
  extends: themes[defaultThemeSlug],
  tokens: {
    '--color-background-body': '#101116',
    '--color-background-surface': '#101116',
    '--color-background-card': '#191b22',
    '--color-background-popover': '#22242d',
    '--color-background-muted': '#20222c',
    '--color-background-gray': '#2a2d38',
    '--color-text-primary': '#f1f2f7',
    '--color-text-secondary': '#abaebf',
    '--color-icon-secondary': '#abaebf',
    '--color-border': '#30323e',
    '--color-border-control': '#505363',
    '--color-border-emphasized': '#666b81',
    '--color-accent': '#b2a3ff',
    '--color-text-accent': '#bcb1ff',
    '--color-icon-accent': '#bcb1ff',
    '--color-accent-muted': '#302b4a',
    '--color-on-accent': '#18152b',
    '--color-success': '#54d9ad',
    '--color-text-success': '#65e2b6',
    '--color-on-success': '#0e2721',
    '--color-success-muted': '#16352e',
    '--color-text-warning': '#f5c66a',
    '--radius-element': '0.5rem',
    '--text-supporting-size': '0.8125rem',
    '--text-heading-1-size': '1.875rem',
  },
  components: {
    text: {
      'color:success': { color: 'var(--color-text-success)' },
      'color:warning': { color: 'var(--color-text-warning)' },
      'color:error': { color: 'var(--color-text-error)' },
    },
    'side-nav': { base: { backgroundColor: 'var(--color-background-card)' } },
    'side-nav-item': {
      selected: {
        backgroundColor: 'var(--color-accent-muted)',
        color: 'var(--color-text-accent)',
        '--color-text-primary': 'var(--color-text-accent)',
      },
    },
  },
});
