// Spike 2.1 — Step 1: Start a session and capture the session_id.
// Run from app/: node scripts/spike-2-1/step1-start.mjs
// Prerequisites: claude CLI installed + authenticated.
// Output: writes .session-state.json for step2-resume.mjs to consume.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STATE_FILE = join(__dirname, '.session-state.json');
// Use app/ as the cwd (same dir step2 must use for resume to work)
const APP_DIR = resolve(__dirname, '../..');

console.log('[spike-2-1:step1] Starting new session...');
console.log(`[spike-2-1:step1] cwd: ${APP_DIR}`);

let sessionId;
let agentReplyText = '';
let errorOccurred = false;

try {
  const q = query({
    prompt:
      'I am running a persistence test. Please remember this exact passphrase: SPIKE-ALPHA-42-MANGO. ' +
      'Do not use any tools. Just reply: "Stored: SPIKE-ALPHA-42-MANGO"',
    options: {
      tools: [],            // disable ALL built-in tools — purely conversational
      permissionMode: 'default',
      cwd: APP_DIR,
    },
  });

  for await (const message of q) {
    if (message.type === 'system' && message.subtype === 'init') {
      sessionId = message.session_id;
      console.log(`[spike-2-1:step1] session_id captured: ${sessionId}`);
      console.log(`[spike-2-1:step1] model: ${message.model}`);
    }
    if (message.type === 'result' && 'result' in message) {
      // Check for error in the result
      if (message.isError) {
        errorOccurred = true;
        console.error(`[spike-2-1:step1] ERROR: Agent returned an error: ${String(message.result)}`);
      } else {
        agentReplyText = String(message.result);
        console.log(`[spike-2-1:step1] Agent reply: ${agentReplyText}`);
      }
      break;  // Process only the first result message
    }
  }
} catch (error) {
  console.error('[spike-2-1:step1] ERROR: Query failed —', error instanceof Error ? error.message : String(error));
  process.exit(1);
}

if (!sessionId) {
  console.error('[spike-2-1:step1] ERROR: No session_id received — spike cannot continue.');
  process.exit(1);
}

if (errorOccurred) {
  console.error('[spike-2-1:step1] ERROR: Agent returned an error result. STATE_FILE not written to avoid a poisoned state.');
  process.exit(1);
}

// Find where the session transcript was written on disk
const claudeProjectsDir = join(homedir(), '.claude', 'projects');
let transcriptPath = 'unknown — check ~/.claude/projects/';
if (existsSync(claudeProjectsDir)) {
  // Sessions are stored as ~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl
  try {
    const projectDirs = readdirSync(claudeProjectsDir);
    for (const dir of projectDirs) {
      const candidate = join(claudeProjectsDir, dir, `${sessionId}.jsonl`);
      if (existsSync(candidate)) {
        transcriptPath = candidate;
        break;
      }
    }
  } catch {
    // non-fatal — best-effort path discovery
  }
}
console.log(`[spike-2-1:step1] Transcript on disk: ${transcriptPath}`);

const state = {
  sessionId,
  capturedAt: new Date().toISOString(),
  cwdUsed: APP_DIR,
  transcriptPath,
};
try {
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
} catch (error) {
  console.error('[spike-2-1:step1] ERROR: Failed to write state file —', error instanceof Error ? error.message : String(error));
  console.error(`[spike-2-1:step1] State file path: ${STATE_FILE}`);
  process.exit(1);
}
console.log(`[spike-2-1:step1] State saved → ${STATE_FILE}`);
console.log('[spike-2-1:step1] Process exits now — simulates a gateway restart.');
console.log('[spike-2-1:step1] Run step2-resume.mjs in a new process to test continuity.');
process.exit(0);
