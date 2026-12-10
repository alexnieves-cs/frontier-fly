import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cspFor, inlineScripts, readCsp, scriptHash, withCsp } from '../../scripts/security/csp.mjs';

const pages = readdirSync('.').filter((f) => f.endsWith('.html'));

describe('content security policy', () => {
  it('covers all 13 pages', () => {
    expect(pages).toHaveLength(13);
  });

  it('puts the charset first and the policy right after it, before any script', () => {
    for (const page of pages) {
      const out = withCsp(readFileSync(page, 'utf8'));
      const head = out.slice(out.indexOf('<head>'));
      const charset = head.search(/<meta charset/i);
      const policy = head.indexOf('http-equiv="Content-Security-Policy"');
      const script = head.search(/<script/i);
      expect(charset).toBeGreaterThan(-1);
      expect(policy).toBeGreaterThan(charset);
      if (script >= 0) expect(policy).toBeLessThan(script);
      expect(out.match(/Content-Security-Policy/g)).toHaveLength(1);
      expect(withCsp(out)).toBe(out);
    }
  });

  it('allows inline scripts by hash only, and no eval', () => {
    for (const page of pages) {
      const html = readFileSync(page, 'utf8');
      const csp = readCsp(withCsp(html))!;
      const scriptSrc = csp.split('; ').find((d) => d.startsWith('script-src '))!;
      expect(scriptSrc).not.toMatch(/'unsafe-inline'|'unsafe-eval'|\*|https?:/);
      for (const body of inlineScripts(html)) expect(scriptSrc).toContain(scriptHash(body));
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("base-uri 'self'");
      expect(csp).toMatch(/default-src 'self'/);
    }
  });

  it('hashes the way browsers do (sha256 of the UTF-8 text, base64)', () => {
    // The CSP spec's own example: an empty script hashes to this.
    expect(scriptHash('')).toBe("'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='");
    expect(cspFor('<script src="a.js"></script>')).not.toContain('sha256');
    // End tags close a script whatever follows the name, as browsers parse them.
    expect(inlineScripts('<script>a()</script ><SCRIPT>b()</SCRIPT\n foo>')).toEqual(['a()', 'b()']);
  });
});
