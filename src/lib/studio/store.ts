import { StudioHost } from './host';
import { StudioSession } from './types';

/**
 * Session files live in `.sakuban/sessions/` next to the spec. The folder ignores itself in
 * git, so transcripts never end up in commits.
 */

export interface SessionSummary {
  cardId: string;
  status: StudioSession['status'];
  branch: string;
  updatedAt: string;
}

const DIR = '.sakuban';

export class SessionStore {
  constructor(private host: StudioHost, private specDir: string) {}

  private path(name: string) {
    return `${DIR}/sessions/${name}`;
  }

  async load(cardId: string): Promise<StudioSession | null> {
    const text = await this.host.readFile(this.specDir, this.path(`${encodeURIComponent(cardId)}.json`));
    if (!text) return null;
    try {
      const session = JSON.parse(text) as StudioSession;
      // A run can't still be going after a restart.
      return session.status === 'working' ? { ...session, status: 'review' } : session;
    } catch {
      return null;
    }
  }

  async list(): Promise<SessionSummary[]> {
    const text = await this.host.readFile(this.specDir, this.path('index.json'));
    try {
      return text ? (JSON.parse(text) as SessionSummary[]) : [];
    } catch {
      return [];
    }
  }

  async save(session: StudioSession): Promise<SessionSummary[]> {
    await this.host.writeFile(this.specDir, `${DIR}/.gitignore`, '*\n');
    await this.host.writeFile(this.specDir, this.path(`${encodeURIComponent(session.cardId)}.json`), JSON.stringify(session, null, 1));
    const summaries = (await this.list()).filter((s) => s.cardId !== session.cardId);
    summaries.push({ cardId: session.cardId, status: session.status, branch: session.branch, updatedAt: session.updatedAt });
    await this.host.writeFile(this.specDir, this.path('index.json'), JSON.stringify(summaries, null, 1));
    return summaries;
  }
}
