export interface MessagingProvider {
  sendText(jid: string, text: string, instance: string): Promise<void>;
}

export const MESSAGING_PROVIDER = 'MESSAGING_PROVIDER';
