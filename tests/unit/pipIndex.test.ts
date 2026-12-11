import { describe, expect, it } from 'vitest';
import { indexPages, normalize, requiresPythonOf } from '../../scripts/py/pip-index.mjs';

describe('pip index (scripts/py/pip-index.mjs)', () => {
  it('normalizes names the way PEP 503 does', () => {
    expect(normalize('FrontierFly')).toBe('frontierfly');
    expect(normalize('nodejs_wheel.binaries')).toBe('nodejs-wheel-binaries');
  });

  it('writes the project list and one link per file with its hash and Requires-Python', () => {
    const files = [
      { name: 'frontierfly-1.5.0.tar.gz', sha256: 'b'.repeat(64) },
      { name: 'frontierfly-1.5.0-py3-none-any.whl', sha256: 'a'.repeat(64) },
    ];
    const pages = indexPages('frontierfly', files, '>=3.10');
    expect(Object.keys(pages).sort()).toEqual(['simple/frontierfly/index.html', 'simple/index.html']);
    expect(pages['simple/index.html']).toContain('<a href="frontierfly/">frontierfly</a>');
    const project = pages['simple/frontierfly/index.html']!;
    expect(project).toContain('<meta name="pypi:repository-version" content="1.0">');
    expect(project).toContain(`<a href="../../files/frontierfly-1.5.0-py3-none-any.whl#sha256=${'a'.repeat(64)}" data-requires-python="&gt;=3.10">frontierfly-1.5.0-py3-none-any.whl</a>`);
    // Sorted by file name, so the page is the same whatever order the directory lists.
    expect(project.indexOf('py3-none-any.whl')).toBeLessThan(project.indexOf('.tar.gz'));
  });

  it('reads Requires-Python from pyproject.toml', () => {
    expect(requiresPythonOf('name = "x"\nrequires-python = ">=3.10"\n')).toBe('>=3.10');
    expect(requiresPythonOf('name = "x"\n')).toBeNull();
  });
});
