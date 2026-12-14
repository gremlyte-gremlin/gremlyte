'use client';

import { FilterTabs } from '@/components/tui';
import { useSettingsTabKeys } from '@/components/settings-detail';
import { settingsHref, SETTINGS_TABS, type SettingsTab } from '@/lib/settings-view';

const tabs = SETTINGS_TABS.map(tab => tab.value);
const options = SETTINGS_TABS.map(tab => ({ ...tab, href: settingsHref(tab.value) }));

export function SettingsTabs({ tab }: { tab: SettingsTab }) {
  useSettingsTabKeys(tabs, tab);
  return <FilterTabs label="Settings sections" options={options} value={tab} />;
}
