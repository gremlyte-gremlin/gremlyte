export const SETTINGS_TABS = [
  { value: 'users', label: 'Users' },
  { value: 'sources', label: 'Sources' },
  { value: 'infra', label: 'Infra' },
] as const;

export type SettingsTab = typeof SETTINGS_TABS[number]['value'];
export type SettingsView = { row?: string; mode?: string; kind?: string; saved?: string };

export function settingsHref(tab: SettingsTab, view: SettingsView = {}, setup = false) {
  const params = new URLSearchParams();
  if (!setup) params.set('tab', tab);
  for (const key of ['row', 'mode', 'kind', 'saved'] as const) if (view[key]) params.set(key, view[key]);
  const query = params.toString();
  return (setup ? '/setup/sources' : '/settings') + (query ? '?' + query : '');
}
