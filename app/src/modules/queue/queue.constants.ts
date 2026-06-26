export const EXECUTION_QUEUE = 'execution';
export const OUTBOUND_QUEUE = 'outbound';
export const OUTBOUND_WORKER = 'OUTBOUND_WORKER';
export const INBOUND_WORKER = 'INBOUND_WORKER';
export const SEND_MESSAGE_JOB_NAME = 'send-message';
export const PROCESS_INBOUND_JOB_NAME = 'process-inbound';

/**
 * D5 seam placeholder — MVP has exactly one (implicit) Project; real
 * jid→Project routing is Epic 6. Job payloads carry projectId now so the
 * schema is forward-compatible, but the value is fixed until a router exists.
 */
export const DEFAULT_PROJECT_ID = 'default';
