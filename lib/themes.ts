// Color themes. Each id (except the default) has a :root[data-theme="<id>"] block in app/globals.css.
export const THEME_KEY = 'gremlyte-theme';
export const DEFAULT_THEME = 'gremlyte';

export const THEMES: { id: string; label: string; light?: boolean }[] = [
  { id: 'gremlyte', label: 'Gremlyte' },
  { id: 'tokyo-night', label: 'Tokyo Night' },
  { id: 'catppuccin-mocha', label: 'Catppuccin Mocha' },
  { id: 'dracula', label: 'Dracula' },
  { id: 'gruvbox-dark', label: 'Gruvbox Dark' },
  { id: 'nord', label: 'Nord' },
  { id: 'github-dark', label: 'GitHub Dark' },
  { id: 'catppuccin-latte', label: 'Catppuccin Latte', light: true },
  { id: 'solarized-light', label: 'Solarized Light', light: true },
  { id: 'github-light', label: 'GitHub Light', light: true },
];

/** Runs in <head> before paint so a saved theme never flashes the default. */
export const THEME_BOOT = `try{var t=localStorage.getItem('${THEME_KEY}');if(t&&t!=='${DEFAULT_THEME}')document.documentElement.dataset.theme=t}catch(e){}`;
