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
