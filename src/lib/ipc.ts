import type { SimpleAgentAPI } from '../../electron/preload';

declare global {
  interface Window {
    simpleAgent?: SimpleAgentAPI;
  }
}

export function getApi(): SimpleAgentAPI {
  if (!window.simpleAgent) {
    throw new Error('SimpleAgent Electron preload bridge is not available in this context.');
  }
  return window.simpleAgent;
}

export function hasElectronBridge(): boolean {
  return Boolean(window.simpleAgent);
}
