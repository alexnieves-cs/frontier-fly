import { describe, expect, it } from 'vitest';
import { errorMessage, isUnsupportedBrowserError, isWasmError, isWebglError } from '../../src/ui/startError';

describe('start errors', () => {
  it('recognises three.js failing to get a WebGL context', () => {
    expect(isWebglError(new Error('Error creating WebGL context.'))).toBe(true);
    expect(isWebglError('Error creating WebGL context.')).toBe(true);
    expect(isUnsupportedBrowserError(new Error('Error creating WebGL context.'))).toBe(true);
  });

  it('recognises a browser without WebAssembly', () => {
    expect(isWasmError(new ReferenceError('WebAssembly is not defined'))).toBe(true);
    expect(isWebglError(new ReferenceError('WebAssembly is not defined'))).toBe(false);
    expect(isUnsupportedBrowserError('ReferenceError: WebAssembly is not defined')).toBe(true);
  });

  it('leaves other failures to show their own message', () => {
    expect(isWebglError(new Error('Failed to fetch plans.json'))).toBe(false);
    expect(isUnsupportedBrowserError(new Error('Failed to fetch plans.json'))).toBe(false);
    expect(errorMessage(new Error('Failed to fetch plans.json'))).toBe('Failed to fetch plans.json');
  });

});
