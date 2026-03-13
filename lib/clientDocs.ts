import { KeyDates, AD_ACCOUNTS } from '@/lib/accounts';

export type { KeyDates };

const EMPTY_KEY_DATES: KeyDates = { period1: '', period2: '', period3: '', endDate: '' };
const KEY_DATES_PREFIX = 'keyDates:';

export function getKeyDates(accountId: string): KeyDates {
  if (typeof window === 'undefined') {
    return AD_ACCOUNTS.find(a => a.id === accountId)?.keyDates ?? { ...EMPTY_KEY_DATES };
  }
  try {
    const stored = localStorage.getItem(KEY_DATES_PREFIX + accountId);
    if (stored) return { ...EMPTY_KEY_DATES, ...JSON.parse(stored) };
  } catch {}
  return AD_ACCOUNTS.find(a => a.id === accountId)?.keyDates ?? { ...EMPTY_KEY_DATES };
}

export function saveKeyDates(accountId: string, kd: KeyDates): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(KEY_DATES_PREFIX + accountId, JSON.stringify(kd));
}

export interface StoredDoc {
  id: string;
  filename: string;
  text: string;
  uploadedAt: string;
}

export interface StoredLearning {
  id: string;
  text: string;
  agentName: string;
  timestamp: string;
}

const PREFIX = 'morpheus_docs_';
const LEARNINGS_PREFIX = 'morpheus_learnings_';

export function getDocs(accountId: string): StoredDoc[] {
  if (typeof window === 'undefined') return [];
  try {
    return JSON.parse(localStorage.getItem(PREFIX + accountId) || '[]');
  } catch {
    return [];
  }
}

export function saveDocs(accountId: string, docs: StoredDoc[]): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(PREFIX + accountId, JSON.stringify(docs));
}

export function getLearnings(accountId: string): StoredLearning[] {
  if (typeof window === 'undefined') return [];
  try {
    return JSON.parse(localStorage.getItem(LEARNINGS_PREFIX + accountId) || '[]');
  } catch {
    return [];
  }
}

export function saveLearnings(accountId: string, learnings: StoredLearning[]): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(LEARNINGS_PREFIX + accountId, JSON.stringify(learnings));
}

const USER_PREFS_PREFIX = 'userPreferences:';

export function getUserPreferences(accountId: string): string {
  if (typeof window === 'undefined') return '';
  try {
    return localStorage.getItem(USER_PREFS_PREFIX + accountId) ?? '';
  } catch { return ''; }
}

export function saveUserPreferences(accountId: string, prefs: string): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(USER_PREFS_PREFIX + accountId, prefs);
}

export function getClientContext(accountId: string | undefined): string {
  if (!accountId) return '';
  const docs = getDocs(accountId);
  const learnings = getLearnings(accountId);

  const parts: string[] = [];

  if (docs.length > 0) {
    const docParts = docs.map(d => `[Document: ${d.filename}]\n${d.text}`);
    parts.push(`CLIENT DOCUMENTS (use these for additional context about the brand, strategy, and goals):\n${docParts.join('\n\n---\n\n')}`);
  }

  if (learnings.length > 0) {
    const learningParts = learnings.map(l =>
      `[${l.agentName} — ${new Date(l.timestamp).toLocaleDateString()}]\n${l.text}`
    );
    parts.push(`SAVED LEARNINGS (key insights saved by the team — treat as institutional knowledge):\n${learningParts.join('\n\n---\n\n')}`);
  }

  if (parts.length === 0) return '';
  return '\n\n' + parts.join('\n\n');
}
