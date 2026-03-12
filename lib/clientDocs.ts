export interface StoredDoc {
  id: string;
  filename: string;
  text: string;
  uploadedAt: string;
}

const PREFIX = 'morpheus_docs_';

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

export function getClientContext(accountId: string | undefined): string {
  if (!accountId) return '';
  const docs = getDocs(accountId);
  if (docs.length === 0) return '';
  const parts = docs.map(d => `[Document: ${d.filename}]\n${d.text}`);
  return `\n\nCLIENT DOCUMENTS (use these for additional context about the brand, strategy, and goals):\n${parts.join('\n\n---\n\n')}`;
}
