// Spike 2.1 — Step 2: Resume session in a FRESH PROCESS and assert continuity.
// Run AFTER step1 completes: node scripts/spike-2-1/step2-resume.mjs
// This process has NO shared in-memory state with step1 — simulates a gateway restart.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STATE_FILE = join(__dirname, '.session-state.json');

if (!existsSync(STATE_FILE)) {
  console.error('[spike-2-1:step2] ERROR: .session-state.json not found. Run step1 first.');
  process.exit(1);
}

let state;
try {
  state = JSON.parse(readFileSync(STATE_FILE, 'utf-8'));
} catch (error) {
  console.error('[spike-2-1:step2] ERROR: Failed to parse .session-state.json —', error instanceof Error ? error.message : String(error));
  process.exit(1);
}

// Validate critical fields
if (!state.sessionId || typeof state.sessionId !== 'string') {
  console.error('[spike-2-1:step2] ERROR: Invalid sessionId in state file:', state.sessionId);
  process.exit(1);
}
if (!state.cwdUsed || typeof state.cwdUsed !== 'string') {
  console.error('[spike-2-1:step2] ERROR: Invalid cwdUsed in state file:', state.cwdUsed);
  process.exit(1);
}
if (!existsSync(state.cwdUsed)) {
  console.error(`[spike-2-1:step2] ERROR: cwdUsed directory does not exist: ${state.cwdUsed}`);
  process.exit(1);
}

console.log('[spike-2-1:step2] =======================================');
console.log('[spike-2-1:step2] FRESH PROCESS — simulating gateway restart.');
console.log(`[spike-2-1:step2] Resuming session: ${state.sessionId}`);
console.log(`[spike-2-1:step2] Step1 captured at: ${state.capturedAt}`);
console.log(`[spike-2-1:step2] Transcript was at: ${state.transcriptPath}`);
console.log('[spike-2-1:step2] =======================================');

let agentReply = '';
let sdkErrorOccurred = false;

try {
  const q = query({
    prompt: 'What exact passphrase did I ask you to remember in this session?',
    options: {
      resume: state.sessionId,
      tools: [],
      permissionMode: 'default',
      cwd: state.cwdUsed,   // MUST match step1's cwd for the resume to locate the session
    },
  });

  for await (const message of q) {
    if (message.type === 'system' && message.subtype === 'init') {
      console.log(`[spike-2-1:step2] Resumed session_id: ${message.session_id}`);
    }
    if (message.type === 'result' && 'result' in message) {
      if (message.isError) {
        sdkErrorOccurred = true;
        console.error(`[spike-2-1:step2] ERROR: Resume query returned an error: ${String(message.result)}`);
      } else {
        agentReply = String(message.result);
        console.log(`[spike-2-1:step2] Agent reply: ${agentReply}`);
      }
      break;  // Process only the first result message
    }
  }
} catch (error) {
  console.error('[spike-2-1:step2] ERROR: Resume query failed —', error instanceof Error ? error.message : String(error));
  process.exit(1);
}

const PASSPHRASE = 'SPIKE-ALPHA-42-MANGO';
const continuityHolds = agentReply.includes(PASSPHRASE);

console.log('\n=== SPIKE-2-1 RESULT ===');
if (sdkErrorOccurred) {
  console.error('⚠️  SDK ERROR — spike result is INCONCLUSIVE (see error above). Do NOT record as NO.');
  console.log('========================\n');
  process.exit(1);
} else if (continuityHolds) {
  console.log(`✅ YES — Session transcript SURVIVED process restart.`);
  console.log(`   Passphrase "${PASSPHRASE}" was recalled from the resumed session.`);
  console.log('   IMPLICATION FOR STORY 2.3:');
  console.log('   → claude-agent.adapter.ts can use options.resume: sessionId natively.');
  console.log('   → Store sessionId per jid in Redis (route:{jid}). No transcript store needed.');
  console.log('========================\n');
  process.exit(0);
} else {
  console.log(`❌ NO — Session transcript DID NOT survive process restart.`);
  console.log(`   Passphrase "${PASSPHRASE}" was NOT recalled. Agent said: ${agentReply || '(empty)'}`);
  console.log('   IMPLICATION FOR STORY 2.3:');
  console.log('   → Native options.resume insufficient for continuity.');
  console.log('   → claude-agent.adapter.ts MUST implement fallback transcript store (see story Dev Notes).');
  console.log('========================\n');
  process.exit(1);  // Non-zero so CI/automation can detect a continuity failure
}
