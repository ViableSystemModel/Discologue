export type RecentConversation = {
  conversationId: string;
  name: string;
  gameId: string;
  gameName?: string;
  teamId?: string;
  teamName?: string;
  accessedAt: number;
};

const STORAGE_KEY = "discologue-recent-conversations";
const MAX_RECENTS = 20;

export function readRecentConversations(): RecentConversation[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is RecentConversation =>
          item != null &&
          typeof item === "object" &&
          typeof item.conversationId === "string" &&
          typeof item.name === "string" &&
          typeof item.gameId === "string" &&
          typeof item.accessedAt === "number",
      )
      .sort((a, b) => b.accessedAt - a.accessedAt)
      .slice(0, MAX_RECENTS);
  } catch {
    return [];
  }
}

export function recordRecentConversation(entry: Omit<RecentConversation, "accessedAt">): void {
  if (typeof localStorage === "undefined") return;
  const next: RecentConversation = {
    ...entry,
    accessedAt: Date.now(),
  };
  const existing = readRecentConversations().filter(
    (item) => item.conversationId !== entry.conversationId,
  );
  const updated = [next, ...existing].slice(0, MAX_RECENTS);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

export function formatRelativeTime(timestamp: number): string {
  const diffSeconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSeconds < 60) return "Just now";
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) return `${diffMinutes}m ago`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  return new Date(timestamp).toLocaleDateString();
}
