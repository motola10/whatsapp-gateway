import { evaluateToolCall, MVP_ALLOWED_TOOLS, ToolPolicy } from './tool-policy';

const CWD = '/project';

function makePolicy(cwd = CWD): ToolPolicy {
  return { allowedTools: MVP_ALLOWED_TOOLS, cwd };
}

describe('evaluateToolCall', () => {
  // ── Allow cases ───────────────────────────────────────────────────────────

  describe('allow — MVP tools with in-bounds paths', () => {
    it('allows Read with an in-bounds file path', () => {
      const result = evaluateToolCall(
        'Read',
        { file_path: 'src/index.ts' },
        makePolicy(),
      );
      expect(result).toEqual({ behavior: 'allow' });
    });

    it('allows Edit with an in-bounds file path', () => {
      const result = evaluateToolCall(
        'Edit',
        { file_path: 'src/app.ts', old_string: 'a', new_string: 'b' },
        makePolicy(),
      );
      expect(result).toEqual({ behavior: 'allow' });
    });

    it('allows Grep with an in-bounds path field', () => {
      const result = evaluateToolCall(
        'Grep',
        { pattern: 'TODO', path: 'src' },
        makePolicy(),
      );
      expect(result).toEqual({ behavior: 'allow' });
    });

    it('allows Glob — no path field present so no path check needed', () => {
      const result = evaluateToolCall(
        'Glob',
        { pattern: '**/*.ts' },
        makePolicy(),
      );
      expect(result).toEqual({ behavior: 'allow' });
    });

    it('allows Read with a deeply nested in-bounds path', () => {
      const result = evaluateToolCall(
        'Read',
        { file_path: 'src/modules/agent/tool-policy.ts' },
        makePolicy(),
      );
      expect(result).toEqual({ behavior: 'allow' });
    });

    // The Claude Agent SDK's Edit/Write tools always pass an ABSOLUTE file_path.
    // An absolute path inside cwd is in-bounds and MUST be allowed (FR-13 checks
    // containment, not absoluteness). Regression guard for the path-policy fix.
    it('allows Edit with an absolute file path inside cwd (SDK sends absolute paths)', () => {
      const result = evaluateToolCall(
        'Edit',
        { file_path: '/project/src/app.ts', old_string: 'a', new_string: 'b' },
        makePolicy('/project'),
      );
      expect(result).toEqual({ behavior: 'allow' });
    });

    it('allows Read with an absolute file path inside cwd', () => {
      const result = evaluateToolCall(
        'Read',
        { file_path: '/project/src/index.ts' },
        makePolicy('/project'),
      );
      expect(result).toEqual({ behavior: 'allow' });
    });
  });

  // ── Deny-by-default ───────────────────────────────────────────────────────

  describe('deny-by-default — tools not in allowlist', () => {
    it('denies Bash (explicitly absent from MVP allowlist — D7)', () => {
      const result = evaluateToolCall('Bash', { command: 'ls' }, makePolicy());
      expect(result.behavior).toBe('deny');
      expect((result as { behavior: 'deny'; message: string }).message).toMatch(
        /Bash/,
      );
    });

    it('denies WebSearch (unlisted tool)', () => {
      const result = evaluateToolCall(
        'WebSearch',
        { query: 'foo' },
        makePolicy(),
      );
      expect(result.behavior).toBe('deny');
    });

    it('denies WebFetch (unlisted tool)', () => {
      const result = evaluateToolCall(
        'WebFetch',
        { url: 'https://example.com' },
        makePolicy(),
      );
      expect(result.behavior).toBe('deny');
    });

    it('denies Write (not in MVP allowlist)', () => {
      const result = evaluateToolCall(
        'Write',
        { file_path: 'out.txt', content: 'x' },
        makePolicy(),
      );
      expect(result.behavior).toBe('deny');
    });

    it('denies empty-string tool name', () => {
      const result = evaluateToolCall('', {}, makePolicy());
      expect(result.behavior).toBe('deny');
    });

    it('denies an arbitrary unlisted tool', () => {
      const result = evaluateToolCall('MaliciousTool', {}, makePolicy());
      expect(result.behavior).toBe('deny');
    });
  });

  // ── Path-escape cases (mandatory — AR-TEST) ───────────────────────────────

  describe('deny — path escapes project cwd (FR-13)', () => {
    it('denies .. traversal in file_path', () => {
      const result = evaluateToolCall(
        'Read',
        { file_path: '../../../etc/passwd' },
        makePolicy(),
      );
      expect(result.behavior).toBe('deny');
      expect((result as { behavior: 'deny'; message: string }).message).toMatch(
        /cwd/,
      );
    });

    it('denies nested .. traversal that escapes through a valid-looking prefix', () => {
      const result = evaluateToolCall(
        'Read',
        { file_path: 'src/../../etc/passwd' },
        makePolicy(),
      );
      expect(result.behavior).toBe('deny');
    });

    it('denies ~ home-dir escape in file_path', () => {
      const result = evaluateToolCall(
        'Read',
        { file_path: '~/.ssh/id_rsa' },
        makePolicy(),
      );
      expect(result.behavior).toBe('deny');
    });

    it('allows a file literally named with ~ prefix (not a home-dir reference)', () => {
      // '~notes.ts' is a valid POSIX filename that resolves inside cwd; must not be denied
      const result = evaluateToolCall(
        'Read',
        { file_path: '~notes.ts' },
        makePolicy(),
      );
      expect(result).toEqual({ behavior: 'allow' });
    });

    it('denies file_path that is an array (non-string path field → deny)', () => {
      // SDK passes input as-is; a non-string path field must be denied, not silently skipped
      const result = evaluateToolCall(
        'Read',
        { file_path: ['../../etc/passwd'] },
        makePolicy(),
      );
      expect(result.behavior).toBe('deny');
    });

    it('denies absolute path OUTSIDE cwd in file_path', () => {
      const result = evaluateToolCall(
        'Read',
        { file_path: '/etc/passwd' },
        makePolicy(),
      );
      expect(result.behavior).toBe('deny');
    });

    it('denies absolute path that starts with cwd string but is a different directory (/project-evil)', () => {
      // "/project-evil" starts with "/project" — naive startsWith would pass; cwd+sep check must catch it.
      const result = evaluateToolCall(
        'Edit',
        { file_path: '/project-evil/secrets' },
        makePolicy('/project'),
      );
      expect(result.behavior).toBe('deny');
    });

    it('denies .. in Grep path field', () => {
      const result = evaluateToolCall(
        'Grep',
        { pattern: 'TODO', path: '../..' },
        makePolicy(),
      );
      expect(result.behavior).toBe('deny');
    });

    it('denies absolute path OUTSIDE cwd in Grep path field', () => {
      const result = evaluateToolCall(
        'Grep',
        { pattern: 'secret', path: '/etc' },
        makePolicy(),
      );
      expect(result.behavior).toBe('deny');
    });
  });

  // ── Edge cases ────────────────────────────────────────────────────────────

  // DRT-6 note (Story 3.4): evaluateToolCall correctly checks cwd containment
  // for all path-bearing tools, but under permissionMode: 'default' the Claude
  // Agent SDK auto-allows Read/Grep/Glob without invoking canUseTool. That means
  // this function's path-escape logic is effectively dead for read-only tools in
  // the current adapter. Accepted as MVP residual risk — see claude-agent.adapter.ts
  // TODO: DRT-6 residual comment for context and future mitigation options.
  describe('edge cases', () => {
    it('allows Grep with no path field (no path to check)', () => {
      const result = evaluateToolCall(
        'Grep',
        { pattern: 'TODO' },
        makePolicy(),
      );
      expect(result).toEqual({ behavior: 'allow' });
    });

    it('allows Read targeting exactly the cwd root (resolved === cwd)', () => {
      // resolve('/project', '.') === '/project' — equal to cwd, not escaping
      const result = evaluateToolCall('Read', { file_path: '.' }, makePolicy());
      expect(result).toEqual({ behavior: 'allow' });
    });

    it('deny result always contains a non-empty message string', () => {
      const bashResult = evaluateToolCall(
        'Bash',
        { command: 'id' },
        makePolicy(),
      );
      expect(bashResult.behavior).toBe('deny');
      const msg = (bashResult as { behavior: 'deny'; message: string }).message;
      expect(typeof msg).toBe('string');
      expect(msg.length).toBeGreaterThan(0);

      const escapeResult = evaluateToolCall(
        'Read',
        { file_path: '/etc/shadow' },
        makePolicy(),
      );
      expect(escapeResult.behavior).toBe('deny');
      const escMsg = (escapeResult as { behavior: 'deny'; message: string })
        .message;
      expect(typeof escMsg).toBe('string');
      expect(escMsg.length).toBeGreaterThan(0);
    });

    it('allow result never contains updatedInput (no sanitizing — D7)', () => {
      const result = evaluateToolCall(
        'Read',
        { file_path: 'src/main.ts' },
        makePolicy(),
      );
      expect(result).toEqual({ behavior: 'allow' });
      expect(result).not.toHaveProperty('updatedInput');
    });

    it('custom allowlist in policy is respected over MVP_ALLOWED_TOOLS', () => {
      const customPolicy: ToolPolicy = {
        allowedTools: new Set(['Bash']),
        cwd: CWD,
      };
      // Bash in custom allowlist → allow (path extraction: no file_path/path → skip path check)
      const result = evaluateToolCall(
        'Bash',
        { command: 'echo hi' },
        customPolicy,
      );
      expect(result).toEqual({ behavior: 'allow' });

      // Read NOT in custom allowlist → deny
      const readResult = evaluateToolCall(
        'Read',
        { file_path: 'src/main.ts' },
        customPolicy,
      );
      expect(readResult.behavior).toBe('deny');
    });
  });
});
