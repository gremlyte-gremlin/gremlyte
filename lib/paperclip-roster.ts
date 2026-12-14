import type { StatusSnapshot } from '@/lib/db';

export interface PaperclipAgent {
  id: string;
  name: string;
  title: string;
  status: string;
  lastHeartbeatAt: string | null;
  history: { snapshots: StatusSnapshot[]; receivedAt: number } | null;
}

export interface PaperclipTeam {
  id: string;
  name: string;
  href: string;
  agents: PaperclipAgent[] | null;
}

export interface PaperclipRoster {
  teams: PaperclipTeam[];
  error?: string;
}
