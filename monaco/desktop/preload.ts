import { contextBridge, ipcRenderer } from 'electron';
import type { PiBridge, PiEventMessage, PiLaunchResult, PiSendResult } from '../src/pi-protocol.js';

// Sandboxed preload: only a narrow, typed ipcRenderer bridge reaches the isolated
// renderer. No Node APIs, no remote objects, no credential or path access.
const bridge: PiBridge = {
  launch(directory: string): Promise<PiLaunchResult> {
    return ipcRenderer.invoke('pi:launch', directory) as Promise<PiLaunchResult>;
  },
  send(sessionId: string, prompt: string): Promise<PiSendResult> {
    return ipcRenderer.invoke('pi:send', sessionId, prompt) as Promise<PiSendResult>;
  },
  abort: (sessionId) => ipcRenderer.invoke('pi:abort', sessionId) as ReturnType<PiBridge['abort']>,
  steer: (sessionId, message) => ipcRenderer.invoke('pi:steer', sessionId, message) as ReturnType<PiBridge['steer']>,
  followUp: (sessionId, message) => ipcRenderer.invoke('pi:followUp', sessionId, message) as ReturnType<PiBridge['followUp']>,
  clearQueue: (sessionId) => ipcRenderer.invoke('pi:clearQueue', sessionId) as ReturnType<PiBridge['clearQueue']>,
  getState: (sessionId) => ipcRenderer.invoke('pi:getState', sessionId) as ReturnType<PiBridge['getState']>,
  getStats: (sessionId) => ipcRenderer.invoke('pi:getStats', sessionId) as ReturnType<PiBridge['getStats']>,
  getModels: (sessionId) => ipcRenderer.invoke('pi:getModels', sessionId) as ReturnType<PiBridge['getModels']>,
  setModel: (sessionId, provider, modelId) => ipcRenderer.invoke('pi:setModel', sessionId, provider, modelId) as ReturnType<PiBridge['setModel']>,
  cycleModel: (sessionId) => ipcRenderer.invoke('pi:cycleModel', sessionId) as ReturnType<PiBridge['cycleModel']>,
  getThinkingLevels: (sessionId) => ipcRenderer.invoke('pi:getThinkingLevels', sessionId) as ReturnType<PiBridge['getThinkingLevels']>,
  setThinkingLevel: (sessionId, level) => ipcRenderer.invoke('pi:setThinkingLevel', sessionId, level) as ReturnType<PiBridge['setThinkingLevel']>,
  cycleThinkingLevel: (sessionId) => ipcRenderer.invoke('pi:cycleThinkingLevel', sessionId) as ReturnType<PiBridge['cycleThinkingLevel']>,
  close(sessionId: string): Promise<{ ok: boolean }> {
    return ipcRenderer.invoke('pi:close', sessionId) as Promise<{ ok: boolean }>;
  },
  pickFolder(): Promise<string | null> {
    return ipcRenderer.invoke('pi:pick-folder') as Promise<string | null>;
  },
  onEvent(listener: (message: PiEventMessage) => void): () => void {
    const wrapped = (_event: Electron.IpcRendererEvent, message: PiEventMessage): void => listener(message);
    ipcRenderer.on('pi:event', wrapped);
    return () => { ipcRenderer.removeListener('pi:event', wrapped); };
  },
};

contextBridge.exposeInMainWorld('piGui', bridge);
