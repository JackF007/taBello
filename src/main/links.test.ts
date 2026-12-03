import { describe, expect, it } from 'vitest';
import { DOCS_URL, REPORT_URL } from '../shared/ipc';
import { isExternalLink } from './links';

describe('links opened in the browser', () => {
  it("opens TaBello's GitHub pages", () => {
    expect(isExternalLink(REPORT_URL)).toBe(true);
    expect(isExternalLink('https://github.com/JackF007/taBello/releases/tag/v0.1.0')).toBe(true);
    expect(isExternalLink(DOCS_URL)).toBe(true);
    expect(isExternalLink('https://github.com/JackF007/taBello/blob/main/docs/architecture.md')).toBe(true);
  });

  it('opens nothing else', () => {
    for (const url of [
      'https://example.com/malware',
      'https://github.com/someone/other',
      'https://github.com/JackF007/taBello/releases/../../someone/other',
      'https://github.com/JackF007/taBello/blob/main/src/main/index.ts',
      'https://github.com/JackF007/taBello/blob/main/docs/../src/x.md',
      'https://github.com/JackF007/taBello/blob/other-branch/docs/how-it-works.md',
      'https://github.com/JackF007/taBello/blob/main/docs/sub/page.md',
      'https://user:pass@github.com/JackF007/taBello/issues',
      'http://github.com/JackF007/taBello/issues',
      'https://github.com.evil.example/x',
      'https://evil.example/?https://github.com/',
      'file:///C:/Windows/System32/calc.exe',
      'javascript:alert(1)',
      'not a url',
    ]) {
      expect(isExternalLink(url)).toBe(false);
    }
  });
});
