import type { AdminSupportMessage } from "@/lib/api";

export interface SupportConversation {
  key: string;
  name: string;
  email: string;
  messages: AdminSupportMessage[];
  lastMessage: AdminSupportMessage;
  unread: number;
  /** The customer wrote last and nobody on staff has answered yet. */
  waiting: boolean;
}

const time = (message: AdminSupportMessage) => new Date(message.created_at).getTime();

/**
 * Groups support messages by customer, newest conversation first. A customer
 * with neither a username nor an email is called `unnamed`.
 */
export function buildConversations(
  messages: AdminSupportMessage[],
  unnamed: string,
): SupportConversation[] {
  const grouped = new Map<string, AdminSupportMessage[]>();
  for (const message of messages) {
    const key = message.user_email || `message-${message.id}`;
    grouped.set(key, [...(grouped.get(key) ?? []), message]);
  }

  return [...grouped.entries()]
    .map(([key, group]) => {
      const ordered = [...group].sort((a, b) => time(a) - time(b) || a.id - b.id);
      const lastMessage = ordered[ordered.length - 1];
      return {
        key,
        name: lastMessage.user_username || lastMessage.user_email || unnamed,
        email: lastMessage.user_email,
        messages: ordered,
        lastMessage,
        unread: ordered.filter((message) => !message.is_from_admin && !message.is_read).length,
        waiting: !lastMessage.is_from_admin,
      };
    })
    .sort(
      (a, b) => time(b.lastMessage) - time(a.lastMessage) || b.lastMessage.id - a.lastMessage.id,
    );
}
