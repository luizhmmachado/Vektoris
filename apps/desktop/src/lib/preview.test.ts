import { describe, expect, it } from 'vitest';
import { PREVIEW_BRIDGE, PREVIEW_PAYLOAD } from './preview';
import { previewMode } from './api';

describe('browser preview fixture', () => {
  it('only activates with the query flag so real runs never see it', () => {
    expect(previewMode('http://localhost:1420/')).toBe(false);
    expect(previewMode('http://localhost:1420/?preview=destroy')).toBe(false);
    expect(previewMode('http://localhost:1420/?preview=1')).toBe(true);
  });

  it('describes a review that is waiting on a decision', () => {
    expect(PREVIEW_BRIDGE.running).toBe(true);
    expect(PREVIEW_PAYLOAD.patches.length).toBeGreaterThan(0);
    expect(PREVIEW_PAYLOAD.workspace.task.status).toBe('waiting_for_permission');
    expect(PREVIEW_PAYLOAD.workspace.root).toBe('/home/dev/projects/at-mail');
  });

  it('never carries credentials into the webview', () => {
    const serialized = JSON.stringify(PREVIEW_PAYLOAD);
    expect(serialized).not.toMatch(/"(api[_-]?key|secret|password|tokenValue)"\s*:/i);
    expect(PREVIEW_PAYLOAD.credentials.every((item) => !('secret' in item))).toBe(true);
  });
});
