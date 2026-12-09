import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import CssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import TsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';
import { downloadFile, readFiles, type OpenedFile } from './files';
import { serializeState, type EditorState, type LayoutState } from './state';
import { getPiBridge, isDesktopMode, PiConversation, PI_STATUS_TEXT } from './pi';
import type { TranscriptBlock } from './pi';
import type { PiBridge, PiCommand, PiExtensionRequest, PiExtensionResponse, PiLaunchResult, PiSendResult, ThinkingLevel } from './pi-protocol';
import './style.css';

const PI_PROMPT_FONT_SIZE = 14;

(window as unknown as { monaco: typeof monaco }).monaco = monaco;
document.body.classList.toggle('desktop', __APP_MODE__ === 'desktop');

self.MonacoEnvironment = {
  getWorker(_workerId: string, label: string): Worker {
    if (label === 'json') return new JsonWorker();
    if (['css', 'scss', 'less'].includes(label)) return new CssWorker();
    if (['html', 'handlebars', 'razor'].includes(label)) return new HtmlWorker();
    if (['typescript', 'javascript'].includes(label)) return new TsWorker();
    return new EditorWorker();
  },
};

function element<T extends HTMLElement>(id: string, type: { new(): T }): T {
  const found: HTMLElement | null = document.getElementById(id);
  if (!(found instanceof type)) throw new Error(`Missing element: ${id}`);
  return found;
}

let currentEditorBackground: string = '';

function updateEditorTheme(): void {
  const color: string = getComputedStyle(document.documentElement).getPropertyValue('--background').trim();
  const context: CanvasRenderingContext2D | null = document.createElement('canvas').getContext('2d');
  if (!color || !context || !CSS.supports('color', color)) return;
  context.fillStyle = color;
  const normalized: string = String(context.fillStyle);
  if (normalized === currentEditorBackground) return;
  currentEditorBackground = normalized;
  monaco.editor.defineTheme('app-theme', {
    base: 'vs-dark',
    inherit: true,
    rules: [],
    colors: { 'editor.background': normalized, 'editorGutter.background': normalized },
  });
  monaco.editor.setTheme('app-theme');
}

updateEditorTheme();
const themeObserver: MutationObserver = new MutationObserver(updateEditorTheme);
themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
themeObserver.observe(document.head, { childList: true, subtree: true, characterData: true });

interface FileTab {
  kind: 'file';
  name: string;
  model: monaco.editor.ITextModel;
  savedVersion: number;
  viewState: monaco.editor.ICodeEditorViewState | null;
  preview: boolean;
}
interface PiTab {
  kind: 'pi';
  name: string;
  preview: false;
  container: HTMLDivElement;
  directoryElement: HTMLElement;
  folderButton: HTMLButtonElement;
  promptModel: monaco.editor.ITextModel;
  promptEditor: monaco.editor.IStandaloneCodeEditor;
  sendButton: HTMLButtonElement;
  statusElement: HTMLElement;
  modelSelect: HTMLSelectElement;
  thinkingSelect: HTMLSelectElement;
  showThinking: HTMLInputElement;
  exportButton: HTMLButtonElement;
  clearDialogs: () => void;
  statsElement: HTMLElement;
  errorElement: HTMLElement;
  queueElement: HTMLElement;
  stopButton: HTMLButtonElement;
  steerButton: HTMLButtonElement;
  followButton: HTMLButtonElement;
  clearButton: HTMLButtonElement;
  busy: boolean;
  sessionControls: HTMLButtonElement[];
  sessionName: HTMLElement;
  refreshCommands: () => void;
  resetTranscript: (lines: string[]) => void;
  disposeOutput: () => void;
  statsVersion: number;
  launchVersion: number;
  conversation: PiConversation;
  sessionId: string | null;
  closing: boolean;
}
type Tab = FileTab | PiTab;
interface Group {
  root: HTMLDivElement;
  tabsElement: HTMLDivElement;
  editorElement: HTMLDivElement;
  editor: monaco.editor.IStandaloneCodeEditor;
  emptyModel: monaco.editor.ITextModel;
  tabs: Tab[];
  active: Tab | null;
}

const groupsElement: HTMLElement = element('groups', HTMLElement);
const fileInput: HTMLInputElement = element('file-input', HTMLInputElement);
const status: HTMLElement = element('status', HTMLElement);
const groups: Group[] = [];
let activeGroup: Group;
let nextId: number = 0;
let nextGroupId: number = 0;
let dragged: { tab: Tab; group: Group } | null = null;
let openingPreview: boolean = false;

function dirty(tab: Tab): boolean {
  return tab.kind === 'file' && tab.model.getAlternativeVersionId() !== tab.savedVersion;
}

function syncGroupViews(group: Group): void {
  group.editorElement.classList.toggle('hidden-pane', group.active?.kind === 'pi');
  for (const tab of group.tabs) {
    if (tab.kind === 'pi') {
      tab.container.classList.toggle('hidden-pane', group.active !== tab);
      if (group.active === tab) tab.promptEditor.layout();
    }
  }
}

function focusGroup(group: Group): void {
  activeGroup = group;
  for (const item of groups) item.root.classList.toggle('focused', item === group);
  status.textContent = group.active?.name ?? 'Open a file to begin.';
}

function activate(group: Group, tab: Tab): void {
  if (group.active && group.active !== tab && group.active.kind === 'file') group.active.viewState = group.editor.saveViewState();
  group.active = tab;
  if (tab.kind === 'file') {
    group.editor.updateOptions({ readOnly: false });
    group.editor.setModel(tab.model);
    if (tab.viewState) group.editor.restoreViewState(tab.viewState);
  }
  syncGroupViews(group);
  focusGroup(group);
  if (tab.kind === 'file') group.editor.focus();
  else tab.promptEditor.focus();
  renderTabs(group);
}

function removeTab(group: Group, tab: Tab): void {
  const index: number = group.tabs.indexOf(tab);
  if (index < 0) return;
  group.tabs.splice(index, 1);
  if (group.active === tab) {
    if (tab.kind === 'file') tab.viewState = group.editor.saveViewState();
    group.active = null;
    if (tab.kind === 'file') {
      group.editor.setModel(group.emptyModel);
      group.editor.updateOptions({ readOnly: true });
    }
    const next: Tab | undefined = group.tabs[Math.min(index, group.tabs.length - 1)];
    if (next) activate(group, next);
    else if (activeGroup === group) {
      syncGroupViews(group);
      focusGroup(group);
    }
  }
  syncGroupViews(group);
  renderTabs(group);
}

function closeTab(group: Group, tab: Tab): void {
  if (tab.kind === 'file' && dirty(tab) && !window.confirm(`Discard unsaved changes to ${tab.name}?`)) return;
  removeTab(group, tab);
  if (tab.kind === 'file') tab.model.dispose();
  else disposePiTab(tab);
  if (group.tabs.length === 0 && groups.length > 1) {
    const parent: HTMLElement | null = group.root.parentElement;
    const destination: Group | undefined = groups.find((item: Group): boolean => item !== group && (parent?.contains(item.root) ?? false))
      ?? groups.find((item: Group): boolean => item !== group);
    const wasActive: boolean = activeGroup === group;
    removeGroup(group);
    if (wasActive && destination) {
      focusGroup(destination);
      destination.editor.focus();
    }
  }
}

function moveTab(source: Group, target: Group, tab: Tab, targetTab: Tab | null): void {
  if (source === target && tab === targetTab) return;
  const oldIndex: number = source.tabs.indexOf(tab);
  if (oldIndex < 0) return;
  const targetIndex: number = targetTab ? target.tabs.indexOf(targetTab) : target.tabs.length;
  if (targetIndex < 0) return;
  if (source === target) {
    source.tabs.splice(oldIndex, 1);
    source.tabs.splice(Math.min(targetIndex, source.tabs.length), 0, tab);
    renderTabs(source);
    return;
  }
  // Moved tabs are pinned so they cannot unexpectedly replace a preview in the destination.
  tab.preview = false;
  if (tab.kind === 'pi') target.root.appendChild(tab.container);
  removeTab(source, tab);
  target.tabs.splice(targetIndex, 0, tab);
  activate(target, tab);
  if (source.tabs.length === 0 && groups.length > 1) removeGroup(source);
}

function removeGroup(group: Group): void {
  const index: number = groups.indexOf(group);
  if (index < 0) return;
  groups.splice(index, 1);
  group.editor.dispose();
  group.emptyModel.dispose();
  const parent: HTMLElement | null = group.root.parentElement;
  group.root.remove();
  if (parent?.classList.contains('split')) {
    const remaining: Element | undefined = Array.from(parent.children).find((child: Element): boolean => !child.classList.contains('divider'));
    if (remaining instanceof HTMLElement) {
      remaining.style.flex = parent.style.flex;
      parent.replaceWith(remaining);
    }
    else parent.remove();
  }
}

function createDivider(container: HTMLElement, direction: 'row' | 'column'): HTMLDivElement {
  const divider: HTMLDivElement = document.createElement('div');
  divider.className = `divider ${direction}`;
  divider.tabIndex = 0;
  divider.setAttribute('role', 'separator');
  divider.setAttribute('aria-orientation', direction === 'row' ? 'vertical' : 'horizontal');
  divider.setAttribute('aria-label', direction === 'row' ? 'Resize left and right groups' : 'Resize top and bottom groups');
  divider.setAttribute('aria-valuemin', '0');
  divider.setAttribute('aria-valuemax', '100');
  divider.setAttribute('aria-valuenow', '50');
  const resize = (coordinate: number): void => {
    const rect: DOMRect = container.getBoundingClientRect();
    const total: number = direction === 'row' ? rect.width : rect.height;
    if (total <= 0) return;
    const start: number = direction === 'row' ? rect.left : rect.top;
    const minimum: number = Math.min(80, total / 2);
    const firstSize: number = Math.max(minimum, Math.min(total - minimum, coordinate - start));
    const ratio: number = firstSize / total;
    const first: Element | null = divider.previousElementSibling;
    const second: Element | null = divider.nextElementSibling;
    if (!(first instanceof HTMLElement) || !(second instanceof HTMLElement)) return;
    first.style.flex = `${ratio} 1 0%`;
    second.style.flex = `${1 - ratio} 1 0%`;
    divider.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
  };
  divider.addEventListener('pointerdown', (event: PointerEvent): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    divider.setPointerCapture(event.pointerId);
  });
  divider.addEventListener('pointermove', (event: PointerEvent): void => {
    if (divider.hasPointerCapture(event.pointerId)) resize(direction === 'row' ? event.clientX : event.clientY);
  });
  divider.addEventListener('pointerup', (event: PointerEvent): void => {
    if (divider.hasPointerCapture(event.pointerId)) divider.releasePointerCapture(event.pointerId);
  });
  divider.addEventListener('keydown', (event: KeyboardEvent): void => {
    const negative: string = direction === 'row' ? 'ArrowLeft' : 'ArrowUp';
    const positive: string = direction === 'row' ? 'ArrowRight' : 'ArrowDown';
    if (event.key !== negative && event.key !== positive) return;
    event.preventDefault();
    const rect: DOMRect = divider.getBoundingClientRect();
    const coordinate: number = direction === 'row' ? rect.left + rect.width / 2 : rect.top + rect.height / 2;
    resize(coordinate + (event.key === positive ? 20 : -20));
  });
  return divider;
}

function splitGroup(group: Group, direction: 'row' | 'column', before: boolean): Group {
  const destination: Group = createGroup();
  const container: HTMLDivElement = document.createElement('div');
  container.className = 'split';
  container.style.flexDirection = direction;
  group.root.replaceWith(container);
  const first: HTMLElement = before ? destination.root : group.root;
  const second: HTMLElement = before ? group.root : destination.root;
  const divider: HTMLDivElement = createDivider(container, direction);
  // The new split inherits the old group's size in its parent; its children start equal.
  container.style.flex = group.root.style.flex;
  group.root.style.flex = '';
  container.append(first, divider, second);
  groups.splice(groups.indexOf(destination), 1);
  groups.splice(groups.indexOf(group) + (before ? 0 : 1), 0, destination);
  return destination;
}

function renderTabs(group: Group): void {
  group.tabsElement.replaceChildren();
  for (const tab of group.tabs) {
    const wrapper: HTMLDivElement = document.createElement('div');
    wrapper.className = `tab${tab === group.active ? ' active' : ''}${tab.preview ? ' preview' : ''}`;
    wrapper.draggable = true;
    wrapper.addEventListener('dragstart', (event: DragEvent): void => {
      dragged = { tab, group };
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', tab.name);
      }
    });
    wrapper.addEventListener('dragend', (): void => {
      dragged = null;
      groupsElement.querySelectorAll<HTMLElement>('.editor').forEach((editorElement: HTMLElement): void => { delete editorElement.dataset.dropEdge; });
    });
    wrapper.addEventListener('dragover', (event: DragEvent): void => {
      if (dragged && (dragged.tab !== tab || dragged.group !== group)) {
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      }
    });
    wrapper.addEventListener('drop', (event: DragEvent): void => {
      event.preventDefault();
      event.stopPropagation();
      if (dragged) moveTab(dragged.group, group, dragged.tab, tab);
      dragged = null;
    });
    const select: HTMLButtonElement = document.createElement('button');
    select.type = 'button';
    select.setAttribute('role', 'tab');
    select.setAttribute('aria-selected', String(tab === group.active));
    select.textContent = `${tab.name}${dirty(tab) ? ' •' : ''}`;
    select.addEventListener('click', (): void => activate(group, tab));
    if (tab.kind === 'file') select.addEventListener('dblclick', (): void => { tab.preview = false; renderTabs(group); });
    const pin: HTMLButtonElement | null = tab.kind === 'file' ? document.createElement('button') : null;
    if (pin) {
      pin.type = 'button';
      pin.className = 'pin';
      pin.textContent = tab.preview ? '◇' : '◆';
      pin.setAttribute('aria-label', `${tab.preview ? 'Pin' : 'Make preview'} ${tab.name}`);
      pin.disabled = dirty(tab);
      pin.addEventListener('click', (): void => {
        if (tab.preview) tab.preview = false;
        else {
          const existing: FileTab | undefined = group.tabs.find((item: Tab): item is FileTab => item.kind === 'file' && item.preview && item !== tab);
          if (existing) { removeTab(group, existing); existing.model.dispose(); }
          tab.preview = true;
        }
        renderTabs(group);
      });
    }
    const close: HTMLButtonElement = document.createElement('button');
    close.type = 'button';
    close.className = 'close';
    close.textContent = '×';
    close.setAttribute('aria-label', `Close ${tab.name}`);
    close.addEventListener('click', (): void => closeTab(group, tab));
    wrapper.append(select);
    if (pin) wrapper.append(pin);
    wrapper.append(close);
    group.tabsElement.append(wrapper);
  }
}

type DropEdge = 'left' | 'right' | 'top' | 'bottom' | 'center';

function getDropEdge(target: HTMLElement, event: DragEvent): DropEdge {
  const rect: DOMRect = target.getBoundingClientRect();
  const x: number = (event.clientX - rect.left) / rect.width;
  const y: number = (event.clientY - rect.top) / rect.height;
  const distance: number = Math.min(x, 1 - x, y, 1 - y);
  if (distance > 0.25) return 'center';
  if (distance === x) return 'left';
  if (distance === 1 - x) return 'right';
  return distance === y ? 'top' : 'bottom';
}

function createGroup(): Group {
  const root: HTMLDivElement = document.createElement('div');
  root.className = 'group';
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', `Editor group ${++nextGroupId}`);
  const tabsElement: HTMLDivElement = document.createElement('div');
  tabsElement.className = 'tabs';
  tabsElement.setAttribute('role', 'tablist');
  tabsElement.setAttribute('aria-label', 'Open files');
  const editorElement: HTMLDivElement = document.createElement('div');
  editorElement.className = 'editor';
  root.append(tabsElement, editorElement);
  groupsElement.append(root);
  const emptyModel: monaco.editor.ITextModel = monaco.editor.createModel('');
  const editor: monaco.editor.IStandaloneCodeEditor = monaco.editor.create(editorElement, { model: emptyModel, readOnly: true, theme: 'app-theme', automaticLayout: true });
  const group: Group = { root, tabsElement, editorElement, editor, emptyModel, tabs: [], active: null };
  groups.push(group);
  registerGroupActions(editor, (): Group => group);
  editor.onDidFocusEditorText((): void => focusGroup(group));
  root.addEventListener('pointerdown', (): void => focusGroup(group));
  tabsElement.addEventListener('dragover', (event: DragEvent): void => { if (dragged) event.preventDefault(); });
  tabsElement.addEventListener('drop', (event: DragEvent): void => {
    event.preventDefault();
    if (dragged) moveTab(dragged.group, group, dragged.tab, null);
    dragged = null;
  });
  editorElement.addEventListener('dragover', (event: DragEvent): void => {
    if (!dragged) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    const edge: DropEdge = getDropEdge(editorElement, event);
    editorElement.dataset.dropEdge = edge;
  });
  editorElement.addEventListener('dragleave', (event: DragEvent): void => {
    if (!(event.relatedTarget instanceof Node) || !editorElement.contains(event.relatedTarget)) delete editorElement.dataset.dropEdge;
  });
  editorElement.addEventListener('drop', (event: DragEvent): void => {
    if (!dragged) return;
    event.preventDefault();
    const edge: DropEdge = getDropEdge(editorElement, event);
    delete editorElement.dataset.dropEdge;
    const source: { tab: Tab; group: Group } = dragged;
    dragged = null;
    if (edge === 'center') {
      moveTab(source.group, group, source.tab, null);
      return;
    }
    const direction: 'row' | 'column' = edge === 'left' || edge === 'right' ? 'row' : 'column';
    const destination: Group = splitGroup(group, direction, edge === 'left' || edge === 'top');
    moveTab(source.group, destination, source.tab, null);
  });
  focusGroup(group);
  return group;
}

function registerGroupActions(editor: monaco.editor.IStandaloneCodeEditor, getGroup: () => Group): void {
  const commands: [string, string, () => void][] = [
    ['open', 'File: Open Files', (): void => openFiles(false)],
    ['preview', 'File: Open Preview', (): void => openFiles(true)],
    ['split-right', 'View: Split Right', (): void => split('row')],
    ['split-down', 'View: Split Down', (): void => split('column')],
    ['close-group', 'View: Close Group', closeGroup],
    ['export-state', 'Diagnostics: Export State', exportState],
  ];
  if (isDesktopMode()) commands.push(['pi-gui', 'Pi GUI: New Session Tab', (): void => newPiTab(getGroup())]);
  for (const [id, label, run] of commands) {
    editor.addAction({ id: `app.${id}`, label, run: (): void => {
      focusGroup(getGroup());
      run();
    } });
  }
}

function addFile(group: Group, file: OpenedFile, preview: boolean): void {
  if (preview) {
    const existing: FileTab | undefined = group.tabs.find((item: Tab): item is FileTab => item.kind === 'file' && item.preview);
    if (existing) { removeTab(group, existing); existing.model.dispose(); }
  }
  const uri: monaco.Uri = monaco.Uri.from({ scheme: 'inmemory', path: `/${nextId++}/${file.name}` });
  const language: string | undefined = monaco.languages.getLanguages().find((item: monaco.languages.ILanguageExtensionPoint): boolean =>
    item.extensions?.some((extension: string): boolean => file.name.toLowerCase().endsWith(extension.toLowerCase())) ?? false,
  )?.id;
  const model: monaco.editor.ITextModel = monaco.editor.createModel(file.content, language, uri);
  const tab: FileTab = { kind: 'file', name: file.name, model, savedVersion: model.getAlternativeVersionId(), viewState: null, preview };
  model.onDidChangeContent((): void => {
    if (dirty(tab)) tab.preview = false;
    const owner: Group | undefined = groups.find((item: Group): boolean => item.tabs.includes(tab));
    if (owner) {
      renderTabs(owner);
    }
  });
  group.tabs.push(tab);
  activate(group, tab);
}


// ---------------------------------------------------------------------------
// pi-gui: desktop-only Pi session tabs (see src/pi.ts and desktop/main.ts).
// ---------------------------------------------------------------------------

function updatePiSend(tab: PiTab): void {
  const promptEmpty: boolean = tab.promptModel.getValue().trim().length === 0;
  const active = tab.sessionId !== null && !tab.closing;
  tab.sendButton.disabled = !active || promptEmpty || tab.busy || tab.conversation.status === 'launching' || tab.conversation.working;
  for (const control of tab.sessionControls) control.disabled = !active || tab.busy || tab.conversation.working;
  tab.stopButton.disabled = !active || !tab.conversation.working || tab.conversation.aborting || tab.busy;
  tab.steerButton.disabled = !active || !tab.conversation.working || promptEmpty || tab.busy;
  tab.followButton.disabled = !active || promptEmpty || tab.busy;
  tab.clearButton.disabled = !active || tab.busy || tab.conversation.steering.length + tab.conversation.followUp.length === 0;
  tab.showThinking.disabled = !active;
  tab.exportButton.disabled = !active;
  tab.modelSelect.disabled = !active || tab.busy || tab.modelSelect.options.length === 0;
  tab.thinkingSelect.disabled = !active || tab.busy || tab.thinkingSelect.options.length === 0 || (tab.thinkingSelect.options.length === 1 && tab.thinkingSelect.value === 'off');
  tab.queueElement.textContent = `queue: ${tab.conversation.steering.length} steer · ${tab.conversation.followUp.length} follow-up`;
}

function piCurrent(tab: PiTab, id: string): boolean { return !tab.closing && tab.sessionId === id; }

async function refreshPiStats(tab: PiTab, bridge: PiBridge, id: string): Promise<void> {
  const version = ++tab.statsVersion;
  tab.statsElement.textContent = 'tokens: – · cost: – · context: –';
  try {
    const result = await bridge.getStats(id);
    if (!piCurrent(tab, id) || version !== tab.statsVersion) return;
    if (!result.ok) { tab.errorElement.textContent = `Stats: ${result.error}`; return; }
    const stats = result.data;
    tab.statsElement.textContent = `tokens: ${stats.tokens?.total ?? '–'} · cost: ${stats.cost ?? '–'} · context: ${stats.contextUsage?.percent == null ? '–' : `${stats.contextUsage.percent}%`}`;
  } catch (error: unknown) { if (piCurrent(tab, id) && version === tab.statsVersion) tab.errorElement.textContent = `Stats: ${String(error)}`; }
}

async function refreshPiSettings(tab: PiTab, bridge: PiBridge, id: string): Promise<void> {
  try {
    const [models, levels, state] = await Promise.all([bridge.getModels(id), bridge.getThinkingLevels(id), bridge.getState(id)]);
    if (!piCurrent(tab, id)) return;
    const errors: string[] = [];
    if (models.ok) {
      const old = tab.modelSelect.value;
      tab.modelSelect.replaceChildren(...models.data.models.map((model) => {
        const option = document.createElement('option');
        option.value = JSON.stringify([model.provider, model.id]); option.textContent = `${model.provider}/${model.id}`; return option;
      }));
      const selected = state.ok && state.data.model ? JSON.stringify([state.data.model.provider, state.data.model.id]) : old;
      if (Array.from(tab.modelSelect.options).some((option) => option.value === selected)) tab.modelSelect.value = selected;
      tab.modelSelect.dataset.lastGood = tab.modelSelect.value;
    } else errors.push(`Models: ${models.error}`);
    if (levels.ok) {
      const old = tab.thinkingSelect.value;
      tab.thinkingSelect.replaceChildren(...levels.data.levels.map((level) => {
        const option = document.createElement('option'); option.value = level; option.textContent = level; return option;
      }));
      const selected = state.ok ? state.data.thinkingLevel : old;
      if (Array.from(tab.thinkingSelect.options).some((option) => option.value === selected)) tab.thinkingSelect.value = selected;
    } else errors.push(`Thinking levels: ${levels.error}`);
    if (state.ok) tab.sessionName.textContent = state.data.sessionName || '(unnamed)';
    else errors.push(`State: ${state.error}`);
    tab.errorElement.textContent = errors.join(' · ');
    updatePiSend(tab);
  } catch (error: unknown) { if (piCurrent(tab, id)) tab.errorElement.textContent = `Settings: ${String(error)}`; }
}

function startPiSession(tab: PiTab, directory: string): void {
  const bridge: PiBridge | null = getPiBridge();
  if (!bridge) return;
  const previous: string | null = tab.sessionId;
  tab.clearDialogs();
  const launchVersion = ++tab.launchVersion;
  ++tab.statsVersion;
  tab.statsElement.textContent = 'tokens: – · cost: – · context: –';
  tab.errorElement.textContent = '';
  tab.busy = false;
  tab.sessionName.textContent = '(unnamed)';
  const panel = tab.container.querySelector<HTMLElement>('.pi-session-panel');
  if (panel) { panel.hidden = true; panel.replaceChildren(); }
  tab.sessionId = null;
  tab.conversation.detach();
  tab.directoryElement.textContent = directory;
  tab.conversation.begin(directory, previous !== null);
  updatePiSend(tab);
  const launch = (): void => {
    void bridge.launch(directory).then((result: PiLaunchResult): void => {
      if (tab.closing || tab.sessionId !== null || tab.launchVersion !== launchVersion) {
        if (result.ok) void bridge.close(result.id);
        return;
      }
      if (!result.ok) {
        tab.conversation.handle({ type: 'launch-failed', error: result.error });
        updatePiSend(tab);
        return;
      }
      tab.sessionId = result.id;
      tab.conversation.bind(bridge, result.id);
      tab.conversation.markReady();
      updatePiSend(tab);
      void refreshPiSettings(tab, bridge, result.id);
      void refreshPiStats(tab, bridge, result.id);
      tab.refreshCommands();
    }).catch((error: unknown): void => {
      if (tab.closing || tab.sessionId !== null || tab.launchVersion !== launchVersion) return;
      tab.conversation.handle({ type: 'launch-failed', error: String(error) });
      updatePiSend(tab);
    });
  };
  if (previous !== null) void bridge.close(previous).then(launch).catch(launch);
  else launch();
}

async function submitPiPrompt(tab: PiTab): Promise<void> {
  const bridge: PiBridge | null = getPiBridge();
  if (!bridge || tab.sessionId === null || tab.closing) return;
  const prompt: string = tab.promptModel.getValue().trim();
  if (prompt.length === 0 || tab.busy || tab.conversation.working || tab.conversation.status === 'launching') return;
  if (/^\/(settings|help|hotkeys)(?:\s|$)/i.test(prompt)) {
    tab.conversation.note('Note: built-in TUI commands are unavailable in pi-gui.');
    return;
  }
  tab.conversation.noteUserPrompt(prompt);
  tab.promptModel.setValue('');
  tab.conversation.markSubmitted();
  updatePiSend(tab);
  const id = tab.sessionId;
  const result: PiSendResult = await bridge.send(id, prompt).catch((error: unknown): PiSendResult => ({ ok: false, error: String(error) }));
  if (!piCurrent(tab, id)) return;
  if (!result.ok) {
    tab.conversation.handle({ type: 'prompt-rejected', prompt, error: `Could not send the prompt: ${result.error}` });
    updatePiSend(tab);
  }
}

function disposePiTab(tab: PiTab): void {
  tab.closing = true;
  tab.clearDialogs();
  const bridge: PiBridge | null = getPiBridge();
  const sessionId: string | null = tab.sessionId;
  tab.sessionId = null;
  if (bridge && sessionId) void bridge.close(sessionId);
  tab.conversation.detach();
  tab.disposeOutput();
  tab.promptEditor.dispose();
  tab.promptModel.dispose();
  tab.container.remove();
}

function createPiTab(group: Group, name: string): PiTab {
  const container: HTMLDivElement = document.createElement('div');
  container.className = 'pi-view';
  container.setAttribute('role', 'group');
  container.setAttribute('aria-label', `${name} pi-gui session`);
  const directoryRow: HTMLDivElement = document.createElement('div');
  directoryRow.className = 'pi-directory-row';
  const folderButton: HTMLButtonElement = document.createElement('button');
  folderButton.type = 'button';
  folderButton.className = 'pi-folder';
  folderButton.textContent = 'Choose folder…';
  const directoryElement: HTMLSpanElement = document.createElement('span');
  directoryElement.className = 'pi-directory';
  directoryElement.setAttribute('role', 'status');
  directoryElement.textContent = 'No working directory selected.';
  directoryRow.append(folderButton, directoryElement);
  const strip = document.createElement('div'); strip.className = 'pi-strip';
  const modelSelect = document.createElement('select'); modelSelect.setAttribute('aria-label', 'Model');
  const thinkingSelect = document.createElement('select'); thinkingSelect.setAttribute('aria-label', 'Thinking level');
  const statsElement = document.createElement('span'); statsElement.className = 'pi-stats';
  statsElement.textContent = 'tokens: – · cost: – · context: –';
  const showThinking = document.createElement('input'); showThinking.type = 'checkbox';
  const thinkingLabel = document.createElement('label'); thinkingLabel.append(showThinking, ' Show thinking');
  const exportButton = document.createElement('button'); exportButton.type = 'button'; exportButton.textContent = 'Export';
  strip.append('Model', modelSelect, 'Thinking', thinkingSelect, thinkingLabel, exportButton, statsElement);
  const errorElement = document.createElement('div'); errorElement.className = 'pi-error'; errorElement.setAttribute('role', 'alert');
  const outputElement: HTMLDivElement = document.createElement('div');
  outputElement.className = 'pi-output';
  const promptElement: HTMLDivElement = document.createElement('div');
  promptElement.className = 'pi-prompt';
  const promptResize: HTMLDivElement = document.createElement('div');
  promptResize.className = 'pi-prompt-resize';
  promptResize.tabIndex = 0;
  promptResize.setAttribute('role', 'separator');
  promptResize.setAttribute('aria-orientation', 'horizontal');
  promptResize.setAttribute('aria-label', 'Resize prompt height');
  const actions: HTMLDivElement = document.createElement('div');
  actions.className = 'pi-actions';
  const sendButton: HTMLButtonElement = document.createElement('button');
  sendButton.type = 'button';
  sendButton.className = 'pi-send';
  sendButton.textContent = 'Send';
  const statusElement: HTMLSpanElement = document.createElement('span');
  statusElement.className = 'pi-status';
  statusElement.setAttribute('role', 'status');
  statusElement.textContent = PI_STATUS_TEXT.idle;
  const button = (label: string): HTMLButtonElement => { const item = document.createElement('button'); item.type = 'button'; item.textContent = label; return item; };
  const stopButton = button('Stop'); const steerButton = button('Steer');
  const followButton = button('Follow-up'); const clearButton = button('Clear queue');
  const queueElement = document.createElement('span'); queueElement.className = 'pi-queue';
  actions.append(sendButton, stopButton, steerButton, followButton, queueElement, clearButton, statusElement);
  const sessionStrip = document.createElement('div'); sessionStrip.className = 'pi-session-strip';
  const newButton = button('New'); const resumeButton = button('Resume…'); const forkButton = button('Fork from…');
  const cloneButton = button('Clone'); const nameButton = button('Name…'); const commandsButton = button('Commands…');
  const sessionName = document.createElement('span'); sessionName.className = 'pi-session-name'; sessionName.textContent = '(unnamed)';
  const panel = document.createElement('div'); panel.className = 'pi-session-panel'; panel.hidden = true;
  sessionStrip.append(newButton, resumeButton, forkButton, cloneButton, nameButton, sessionName, commandsButton);
  const dialogPanel = document.createElement('div'); dialogPanel.className = 'pi-dialog-panel'; dialogPanel.hidden = true;
  dialogPanel.setAttribute('role', 'group'); dialogPanel.setAttribute('aria-label', 'Extension dialog');
  container.append(directoryRow, sessionStrip, panel, strip, errorElement, dialogPanel, outputElement, promptResize, promptElement, actions);
  group.root.append(container);
  const promptModel: monaco.editor.ITextModel = monaco.editor.createModel('', 'plaintext', monaco.Uri.from({ scheme: 'inmemory', path: `/pi-prompt/${nextId++}` }));
  const promptEditor: monaco.editor.IStandaloneCodeEditor = monaco.editor.create(promptElement, { model: promptModel, theme: 'app-theme', automaticLayout: true, wordWrap: 'on', fontSize: PI_PROMPT_FONT_SIZE, minimap: { enabled: false } });
  let promptHeight: number | undefined;
  const resizePrompt = (height: number): void => {
    const viewHeight: number = container.getBoundingClientRect().height;
    if (viewHeight <= 0) return;
    promptHeight = Math.max(60, Math.min(viewHeight * 0.75, height));
    promptElement.style.flex = `0 0 ${promptHeight}px`;
    promptEditor.layout();
  };
  promptResize.addEventListener('pointerdown', (event: PointerEvent): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    promptResize.setPointerCapture(event.pointerId);
  });
  promptResize.addEventListener('pointermove', (event: PointerEvent): void => {
    if (promptResize.hasPointerCapture(event.pointerId)) {
      resizePrompt(promptElement.getBoundingClientRect().bottom - event.clientY);
    }
  });
  promptResize.addEventListener('pointerup', (event: PointerEvent): void => {
    if (promptResize.hasPointerCapture(event.pointerId)) promptResize.releasePointerCapture(event.pointerId);
  });
  promptResize.addEventListener('keydown', (event: KeyboardEvent): void => {
    if (event.key === 'Enter' || event.key === 'Escape') { promptResize.blur(); return; }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    resizePrompt(promptElement.getBoundingClientRect().height + (event.key === 'ArrowUp' ? 24 : -24));
  });
  const promptResizeObserver: ResizeObserver = new ResizeObserver((): void => {
    if (promptHeight !== undefined) resizePrompt(promptHeight);
  });
  promptResizeObserver.observe(container);
  registerGroupActions(promptEditor, (): Group => groups.find((item: Group): boolean => item.tabs.some((entry: Tab): boolean => entry.kind === 'pi' && entry.container === container)) ?? activeGroup);
  interface BlockEditor { element: HTMLDivElement; editor: monaco.editor.IStandaloneCodeEditor; model: monaco.editor.ITextModel; }
  const blockEditors = new Map<string, BlockEditor>();
  const clearOutput = (): void => {
    for (const item of blockEditors.values()) { item.editor.dispose(); item.model.dispose(); item.element.remove(); }
    blockEditors.clear();
  };
  let unsubscribeOutput = (): void => {};
  let sticky = true;
  let frame: number | undefined;
  outputElement.addEventListener('scroll', () => { sticky = outputElement.scrollHeight - outputElement.scrollTop - outputElement.clientHeight <= 8; });
  const chaseBottom = (): void => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    outputElement.scrollTop = outputElement.scrollHeight;
    let previousHeight = outputElement.scrollHeight;
    let frames = 0;
    const chase = (): void => {
      frame = undefined;
      if (tab.closing || tab.container !== container) return;
      const height = outputElement.scrollHeight;
      if (height - outputElement.scrollTop - outputElement.clientHeight > 200) { sticky = false; return; }
      outputElement.scrollTop = height;
      frames++;
      if (frames < 2 || (frames < 3 && height > previousHeight)) frame = requestAnimationFrame(chase);
      previousHeight = height;
    };
    frame = requestAnimationFrame(chase);
  };
  const renderBlocks = (source: readonly TranscriptBlock[], active: readonly string[]): void => {
    if (tab.closing) return;
    const wasSticky = sticky || outputElement.scrollHeight - outputElement.scrollTop - outputElement.clientHeight <= 200;
    let blocks = [...source];
    // Limit live Monaco instances to 40 by combining the oldest non-streaming blocks.
    if (blocks.length > 40) {
      const mergeCount = blocks.length - 39;
      const selected = blocks.filter((block) => !active.includes(block.id)).slice(0, mergeCount);
      if (selected.length > 1) {
        const ids = new Set(selected.map((block) => block.id));
        const merged: TranscriptBlock = { id: `merged:${JSON.stringify(selected.map((block) => block.id))}`, kind: selected[0].kind, lines: selected.flatMap((block) => block.lines) };
        let inserted = false;
        blocks = blocks.flatMap((block) => {
          if (!ids.has(block.id)) return [block];
          if (inserted) return [];
          inserted = true; return [merged];
        });
      }
    }
    const wanted = new Set(blocks.map((block) => block.id));
    for (const [id, item] of blockEditors) if (!wanted.has(id)) {
      item.editor.dispose(); item.model.dispose(); item.element.remove(); blockEditors.delete(id);
    }
    let previousElement: HTMLElement | null = null;
    for (const block of blocks) {
      let item = blockEditors.get(block.id);
      if (!item) {
        const element = document.createElement('div');
        element.className = `pi-block pi-block-${block.kind}`;
        outputElement.append(element);
        const model = monaco.editor.createModel('', 'plaintext');
        const editor = monaco.editor.create(element, { model, readOnly: true, domReadOnly: true, theme: 'app-theme', automaticLayout: true, wordWrap: 'on', minimap: { enabled: false }, glyphMargin: false, lineNumbers: 'off', folding: false, lineDecorationsWidth: 0, lineNumbersMinChars: 0, scrollBeyondLastLine: false, fontSize: block.kind === 'reply' ? PI_PROMPT_FONT_SIZE : 12, lineHeight: 18, scrollbar: { vertical: 'hidden', horizontal: 'hidden', alwaysConsumeMouseWheel: false }, overviewRulerLanes: 0 });
        item = { element, editor, model }; blockEditors.set(block.id, item);
        const current = item;
        editor.onDidContentSizeChange(() => { current.element.style.height = `${Math.max(18, editor.getContentHeight())}px`; editor.layout(); });
      }
      const value = block.lines.join('\n');
      if (item.model.getValue() !== value) item.model.setValue(value);
      item.element.style.height = `${Math.max(18, item.editor.getContentHeight())}px`;
      const nextElement: Element | null = previousElement ? previousElement.nextElementSibling : outputElement.firstElementChild;
      if (nextElement !== item.element) outputElement.insertBefore(item.element, nextElement);
      previousElement = item.element;
      item.editor.layout();
    }
    if (wasSticky) chaseBottom();
  };
  const tab: PiTab = {
    kind: 'pi', name, preview: false, container, directoryElement, folderButton,
    promptModel, promptEditor, sendButton, statusElement,
    modelSelect, thinkingSelect, showThinking, exportButton, clearDialogs: () => {}, statsElement, errorElement, queueElement, stopButton, steerButton, followButton, clearButton,
    busy: false, sessionControls: [newButton, resumeButton, forkButton, cloneButton, nameButton, commandsButton], sessionName,
    refreshCommands: () => {}, resetTranscript: () => {}, disposeOutput: () => { promptResizeObserver.disconnect(); if (frame !== undefined) cancelAnimationFrame(frame); unsubscribeOutput(); clearOutput(); }, statsVersion: 0, launchVersion: 0,
    conversation: new PiConversation(
      (text: string): void => { statusElement.textContent = text; updatePiSend(tab); },
      (event): void => {
        updatePiSend(tab);
        if (event.type === 'agent-settled' && tab.sessionId) {
          const bridge = getPiBridge(); if (bridge) void refreshPiStats(tab, bridge, tab.sessionId);
        }
        if (event.type === 'extension-ui-request') enqueueDialog(event.request);
      if (event.type === 'exited') { tab.clearDialogs(); tab.sessionId = null; updatePiSend(tab); }
      if (event.type === 'thinking-level-changed') thinkingSelect.value = event.level;
        if (event.type === 'session-info-changed') { sessionName.textContent = event.name || '(unnamed)'; tab.refreshCommands(); }
      },
    ),
    sessionId: null,
    closing: false,
  };
  // Recreate the conversation sink so its internal update indexes match rebuilt history.
  const freshConversation = (): PiConversation => new PiConversation(
    (text) => { statusElement.textContent = text; updatePiSend(tab); },
    (event) => {
      updatePiSend(tab);
      if (event.type === 'agent-settled' && tab.sessionId) { const bridge = getPiBridge(); if (bridge) void refreshPiStats(tab, bridge, tab.sessionId); }
      if (event.type === 'extension-ui-request') enqueueDialog(event.request);
      if (event.type === 'exited') { tab.clearDialogs(); tab.sessionId = null; updatePiSend(tab); }
      if (event.type === 'thinking-level-changed') thinkingSelect.value = event.level;
      if (event.type === 'session-info-changed') { sessionName.textContent = event.name || '(unnamed)'; tab.refreshCommands(); }
    },
  );
  unsubscribeOutput = tab.conversation.subscribe(renderBlocks);
  tab.resetTranscript = (lines): void => {
    const bridge = getPiBridge(); const id = tab.sessionId;
    tab.conversation.detach(); unsubscribeOutput(); clearOutput();
    sticky = true;
    tab.conversation = freshConversation();
    unsubscribeOutput = tab.conversation.subscribe(renderBlocks);
    tab.conversation.showThinking = showThinking.checked;
    if (bridge && id) tab.conversation.bind(bridge, id);
    tab.conversation.setBlocks(lines);
    chaseBottom();
    tab.conversation.markReady();
  };
  const dialogs: PiExtensionRequest[] = [];
  let answering = false;
  tab.clearDialogs = (): void => { dialogs.length = 0; answering = false; dialogPanel.hidden = true; dialogPanel.replaceChildren(); };
  const renderDialog = (): void => {
    dialogPanel.replaceChildren();
    const request = dialogs[0]; dialogPanel.hidden = !request;
    if (!request) return;
    const title = document.createElement('strong'); title.textContent = request.title; dialogPanel.append(title);
    const answer = (response: PiExtensionResponse): void => {
      const bridge = getPiBridge(); const id = tab.sessionId;
      if (!bridge || !id || !piCurrent(tab, id) || answering) return;
      answering = true;
      void bridge.extensionResponse(id, request.requestId, response).then((result) => {
        if (!piCurrent(tab, id) || dialogs[0] !== request) return;
        if (!result.ok) { errorElement.textContent = result.error; return; }
        const value = 'cancelled' in response ? 'cancelled' : 'confirmed' in response ? String(response.confirmed) : response.value;
        tab.conversation.note(`Dialog answer: ${value}`); dialogs.shift(); renderDialog();
      }).catch((error: unknown) => { if (piCurrent(tab, id) && dialogs[0] === request) errorElement.textContent = String(error); })
        .finally(() => { if (piCurrent(tab, id)) answering = false; });
    };
    if (request.method === 'select') for (const option of request.options) { const choice = button(option); choice.addEventListener('click', () => answer({ value: option })); dialogPanel.append(choice); }
    if (request.method === 'confirm') {
      const message = document.createElement('span'); message.textContent = request.message; dialogPanel.append(message);
      for (const [label, confirmed] of [['Yes', true], ['No', false]] as const) { const choice = button(label); choice.addEventListener('click', () => answer({ confirmed })); dialogPanel.append(choice); }
    }
    if (request.method === 'input' || request.method === 'editor') {
      const input = request.method === 'editor' ? document.createElement('textarea') : document.createElement('input');
      input.setAttribute('aria-label', request.title || 'Dialog answer');
      if (request.method === 'input') input.placeholder = request.placeholder ?? ''; else input.value = request.prefill ?? '';
      const submit = button('Submit'); submit.addEventListener('click', () => answer({ value: input.value })); dialogPanel.append(input, submit);
    }
    const cancel = button('Cancel'); cancel.addEventListener('click', () => answer({ cancelled: true })); dialogPanel.append(cancel);
  };
  const enqueueDialog = (request: PiExtensionRequest): void => { if (tab.closing || !tab.sessionId) return; dialogs.push(request); if (dialogs.length === 1) renderDialog(); };
  showThinking.addEventListener('change', () => { if (!tab.closing && tab.sessionId) tab.conversation.showThinking = showThinking.checked; });
  exportButton.addEventListener('click', () => {
    const bridge = getPiBridge(); const id = tab.sessionId;
    if (!bridge || !id || !piCurrent(tab, id)) return;
    void bridge.export(id).then((result) => {
      if (!piCurrent(tab, id)) return;
      if (!result.ok) tab.conversation.note(`Error: ${result.error}`);
      else if (!result.data.cancelled) tab.conversation.note(`Exported: ${result.data.path}`);
    }).catch((error: unknown) => { if (piCurrent(tab, id)) tab.conversation.note(`Error: ${String(error)}`); });
  });
  let commands: PiCommand[] = []; let commandVersion = 0;
  let renderCommandPanel: (() => void) | null = null;
  tab.refreshCommands = (): void => {
    const bridge = getPiBridge(); const id = tab.sessionId; const version = ++commandVersion;
    commands = [];
    if (!bridge || !id) return;
    void bridge.getCommands(id).then((result) => {
      if (!piCurrent(tab, id) || version !== commandVersion) return;
      if (result.ok) commands = result.data.commands.filter((item) => !/^(?:settings|help|hotkeys)$/i.test(item.name.replace(/^\//, '')));
      else errorElement.textContent = `Commands: ${result.error}`;
      if (!panel.hidden && panel.querySelector('.pi-command-list')) renderCommandPanel?.();
    }).catch((error: unknown) => { if (piCurrent(tab, id) && version === commandVersion) errorElement.textContent = `Commands: ${String(error)}`; });
  };
  const showPanel = (): void => { panel.replaceChildren(); panel.hidden = false; };
  const showError = (error: string): void => { errorElement.textContent = error; };
  const transition = async (operation: (bridge: PiBridge, id: string) => Promise<{ ok: true; data: { cancelled: boolean } } | { ok: false; error: string }>, divider: string): Promise<void> => {
    const bridge = getPiBridge(); const id = tab.sessionId;
    if (!bridge || !id || tab.busy || tab.conversation.working) return;
    tab.busy = true; panel.hidden = true; updatePiSend(tab);
    try {
      const result = await operation(bridge, id);
      if (!piCurrent(tab, id)) return;
      if (!result.ok) { showError(result.error); return; }
      if (result.data.cancelled) { tab.conversation.note('Session change cancelled.'); return; }
      const history = await bridge.getMessages(id);
      if (!piCurrent(tab, id)) return;
      if (!history.ok) { showError(`History: ${history.error}`); return; }
      const lines = history.data.messages.flatMap((message): string[] => {
        const role = message['role']; const content = message['content'];
        const text = typeof content === 'string' ? content : Array.isArray(content) ? content.flatMap((block: unknown): string[] => {
          if (typeof block !== 'object' || block === null || !('type' in block)) return [];
          if (block.type === 'image') return ['[image]'];
          return block.type === 'text' && 'text' in block && typeof block.text === 'string' ? [block.text] : [];
        }).join('') : '';
        const label = role === 'user' ? 'You' : role === 'assistant' ? 'Pi' : role === 'toolResult' || role === 'tool' ? 'Tool' : '';
        return label && text ? [`${label}: ${text}`] : [];
      });
      tab.resetTranscript([divider, ...lines]);
      void refreshPiSettings(tab, bridge, id); void refreshPiStats(tab, bridge, id); tab.refreshCommands();
    } catch (error: unknown) { if (piCurrent(tab, id)) showError(String(error)); }
    finally { if (piCurrent(tab, id)) { tab.busy = false; updatePiSend(tab); } }
  };
  newButton.addEventListener('click', () => {
    const bridge = getPiBridge(); const id = tab.sessionId;
    if (!bridge || !id || tab.busy) return;
    tab.busy = true; updatePiSend(tab);
    void bridge.getMessages(id).then((result) => {
      if (!piCurrent(tab, id)) return;
      tab.busy = false; updatePiSend(tab);
      if (!result.ok) { showError(result.error); return; }
      if (result.data.messages.length && !window.confirm('Start a new session? The current conversation will be replaced.')) return;
      void transition((b, session) => b.newSession(session), '— new session —');
    }).catch((error: unknown) => { if (piCurrent(tab, id)) { tab.busy = false; updatePiSend(tab); showError(String(error)); } });
  });
  cloneButton.addEventListener('click', () => { void transition((b, id) => b.clone(id), '— cloned session —'); });
  resumeButton.addEventListener('click', () => {
    const bridge = getPiBridge(); const id = tab.sessionId; if (!bridge || !id) return;
    showPanel(); const marker = document.createTextNode('Loading sessions…'); panel.append(marker);
    void bridge.listSessions(id).then((result) => {
      if (!piCurrent(tab, id) || panel.hidden || !marker.isConnected) return;
      panel.replaceChildren(); if (!result.ok) { showError(result.error); return; }
      if (!result.data.sessions.length) panel.textContent = 'No sessions found.';
      for (const session of result.data.sessions) { const label = session.name || session.id; const item = button(`${label} · ${new Date(session.mtime).toLocaleString()}`); item.addEventListener('click', () => { void transition((b, current) => b.switchSession(current, session.path), `— switched to session ${label} —`); }); panel.append(item); }
    }).catch((error: unknown) => { if (piCurrent(tab, id)) showError(String(error)); });
  });
  forkButton.addEventListener('click', () => {
    const bridge = getPiBridge(); const id = tab.sessionId; if (!bridge || !id) return;
    showPanel(); const marker = document.createTextNode('Loading fork points…'); panel.append(marker);
    void bridge.getForkMessages(id).then((result) => {
      if (!piCurrent(tab, id) || panel.hidden || !marker.isConnected) return;
      panel.replaceChildren(); if (!result.ok) { showError(result.error); return; }
      if (!result.data.messages.length) panel.textContent = 'No fork points found.';
      for (const message of result.data.messages) { const item = button(message.text.slice(0, 160)); item.addEventListener('click', () => { void transition((b, current) => b.fork(current, message.entryId), '— forked session —'); }); panel.append(item); }
    }).catch((error: unknown) => { if (piCurrent(tab, id)) showError(String(error)); });
  });
  nameButton.addEventListener('click', () => {
    showPanel(); const input = document.createElement('input'); input.setAttribute('aria-label', 'Session name'); input.value = sessionName.textContent === '(unnamed)' ? '' : sessionName.textContent ?? '';
    const save = button('Save name'); panel.append(input, save); input.focus();
    const submit = (): void => { const bridge = getPiBridge(); const id = tab.sessionId; if (!bridge || !id) return; void bridge.setSessionName(id, input.value).then((result) => { if (!piCurrent(tab, id)) return; if (!result.ok) showError(result.error); else { sessionName.textContent = input.value || '(unnamed)'; panel.hidden = true; } }).catch((error: unknown) => { if (piCurrent(tab, id)) showError(String(error)); }); };
    save.addEventListener('click', submit); input.addEventListener('keydown', (event) => { if (event.key === 'Enter') submit(); });
  });
  commandsButton.addEventListener('click', () => {
    showPanel(); const input = document.createElement('input'); input.setAttribute('aria-label', 'Filter commands'); const list = document.createElement('div'); list.className = 'pi-command-list'; panel.append(input, list);
    const render = (): void => { list.replaceChildren(); for (const command of commands) { const name = command.source === 'skill' && !command.name.startsWith('skill:') ? `skill:${command.name}` : command.name.replace(/^\//, ''); if (!`${name} ${command.description ?? ''} ${command.source}`.toLowerCase().includes(input.value.toLowerCase())) continue; const item = button(`/${name} — ${command.description ?? ''} [${command.source === 'prompt' ? 'template' : command.source}]`); item.addEventListener('click', () => { panel.hidden = true; promptModel.setValue(`/${name}`); void submitPiPrompt(tab); }); list.append(item); } };
    renderCommandPanel = render;
    input.addEventListener('input', render); render(); input.focus();
  });
  folderButton.addEventListener('click', (): void => {
    const bridge: PiBridge | null = getPiBridge();
    if (!bridge) return;
    folderButton.disabled = true;
    void bridge.pickFolder().then((directory: string | null): void => {
      if (tab.closing) return;
      if (directory === null) {
        statusElement.textContent = 'Folder selection cancelled; the current session is unchanged.';
        return;
      }
      startPiSession(tab, directory);
    }).catch((error: unknown): void => {
      if (tab.closing) return;
      statusElement.textContent = `Could not open the folder picker: ${String(error)}`;
    }).finally((): void => { folderButton.disabled = tab.closing; });
  });
  const runAction = async (action: 'stop' | 'steer' | 'follow' | 'clear'): Promise<void> => {
    const bridge = getPiBridge(); const id = tab.sessionId;
    if (!bridge || !id || tab.closing || tab.busy) return;
    const text = promptModel.getValue().trim();
    if ((action === 'steer' || action === 'follow') && !text) return;
    tab.busy = true;
    if (action === 'stop') { tab.conversation.markStopping(); statusElement.textContent = 'stopping…'; }
    updatePiSend(tab);
    try {
      const result = action === 'stop' ? await bridge.abort(id) : action === 'steer' ? await bridge.steer(id, text) : action === 'follow' ? await bridge.followUp(id, text) : await bridge.clearQueue(id);
      if (!piCurrent(tab, id)) return;
      if (!result.ok) tab.conversation.note(`Error: ${result.error}`);
      else if (action === 'steer' || action === 'follow') {
        if (promptModel.getValue().trim() === text) promptModel.setValue('');
        tab.conversation.note(`${action === 'steer' ? 'Steered' : 'Queued'}: ${text}`);
      }
    } catch (error: unknown) { if (piCurrent(tab, id)) tab.conversation.note(`Error: ${String(error)}`); }
    finally {
      if (piCurrent(tab, id)) { tab.busy = false; if (action === 'stop' && tab.conversation.aborting) tab.conversation.finishStopping(); updatePiSend(tab); }
    }
  };
  stopButton.addEventListener('click', () => { void runAction('stop'); });
  steerButton.addEventListener('click', () => { void runAction('steer'); });
  followButton.addEventListener('click', () => { void runAction('follow'); });
  clearButton.addEventListener('click', () => { void runAction('clear'); });
  modelSelect.addEventListener('change', () => {
    const bridge = getPiBridge(); const id = tab.sessionId;
    if (!bridge || !id || tab.busy) return;
    const option = modelSelect.selectedOptions[0];
    const model = option ? JSON.parse(option.value) as [string, string] : null;
    if (!model) return;
    tab.busy = true; updatePiSend(tab);
    void bridge.setModel(id, model[0], model[1]).then(async (result) => {
      if (!piCurrent(tab, id)) return;
      if (!result.ok) { modelSelect.value = modelSelect.dataset.lastGood ?? ''; errorElement.textContent = `Model: ${result.error}`; }
      await refreshPiSettings(tab, bridge, id);
      if (piCurrent(tab, id) && !result.ok) errorElement.textContent = `Model: ${result.error}`;
    }).catch((error: unknown) => { if (piCurrent(tab, id)) { modelSelect.value = modelSelect.dataset.lastGood ?? ''; errorElement.textContent = `Model: ${String(error)}`; } }).finally(() => { if (piCurrent(tab, id)) { tab.busy = false; updatePiSend(tab); } });
  });
  thinkingSelect.addEventListener('change', () => {
    const bridge = getPiBridge(); const id = tab.sessionId;
    if (!bridge || !id || tab.busy) return;
    tab.busy = true; updatePiSend(tab);
    void bridge.setThinkingLevel(id, thinkingSelect.value as ThinkingLevel).then(async (result) => {
      if (!piCurrent(tab, id)) return;
      await refreshPiSettings(tab, bridge, id);
      if (piCurrent(tab, id) && !result.ok) errorElement.textContent = `Thinking level: ${result.error}`;
    }).catch((error: unknown) => { if (piCurrent(tab, id)) errorElement.textContent = `Thinking level: ${String(error)}`; }).finally(() => { if (piCurrent(tab, id)) { tab.busy = false; updatePiSend(tab); } });
  });
  sendButton.addEventListener('click', (): void => { void submitPiPrompt(tab); });
  promptEditor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, (): void => { void submitPiPrompt(tab); });
  promptModel.onDidChangeContent((): void => { updatePiSend(tab); });
  updatePiSend(tab);
  return tab;
}

function newPiTab(group: Group): void {
  if (!isDesktopMode() || getPiBridge() === null) return;
  let name: string = 'pi-gui';
  let suffix: number = 1;
  const allNames: string[] = groups.flatMap((item: Group): string[] => item.tabs.map((tab: Tab): string => tab.name));
  while (allNames.includes(name)) name = `pi-gui ${++suffix}`;
  const tab: PiTab = createPiTab(group, name);
  group.tabs.push(tab);
  activate(group, tab);
}

createGroup();
const newMenu: HTMLElement = element('new-menu', HTMLElement);
const newMenuButton: HTMLButtonElement = element('new-menu-button', HTMLButtonElement);
function closeNewMenu(): void {
  newMenu.hidden = true;
  newMenuButton.setAttribute('aria-expanded', 'false');
}
function newFile(): void {
  closeNewMenu();
  const base: string = 'Untitled';
  let name: string = base;
  let suffix: number = 1;
  while (groups.some((group: Group): boolean => group.tabs.some((tab: Tab): boolean => tab.name === name))) name = `${base} ${++suffix}`;
  addFile(activeGroup, { name, content: '' }, false);

}
element('new-file', HTMLButtonElement).addEventListener('click', (): void => newFile());
element('new-text', HTMLButtonElement).addEventListener('click', (): void => newFile());
element('open-file', HTMLButtonElement).addEventListener('click', (): void => openFiles(false));
element('new-pi', HTMLButtonElement).addEventListener('click', (): void => {
  if (!isDesktopMode()) return;
  newPiTab(activeGroup);
});
newMenuButton.addEventListener('click', (): void => {
  newMenu.hidden = !newMenu.hidden;
  newMenuButton.setAttribute('aria-expanded', String(!newMenu.hidden));
});
document.addEventListener('click', (event: MouseEvent): void => {
  if (event.target instanceof Node && !newMenu.contains(event.target) && !newMenuButton.contains(event.target)) closeNewMenu();
});
document.addEventListener('keydown', (event: KeyboardEvent): void => {
  if (event.key === 'Escape' && !newMenu.hidden) { closeNewMenu(); newMenuButton.focus(); }
});
element('command-search', HTMLInputElement).addEventListener('focus', (): void => {
  const editor: monaco.editor.IStandaloneCodeEditor = activeGroup.active?.kind === 'pi' ? activeGroup.active.promptEditor : activeGroup.editor;
  editor.focus();
  editor.trigger('toolbar', 'editor.action.quickCommand', null);
});
function openFiles(preview: boolean): void {
  openingPreview = preview;
  fileInput.multiple = !preview;
  fileInput.click();
}
fileInput.addEventListener('change', (): void => {
  const files: FileList | null = fileInput.files;
  if (!files || files.length === 0) return;
  const group: Group = activeGroup;
  const preview: boolean = openingPreview;
  void readFiles(files).then((opened: OpenedFile[]): void => {
    const destination: Group = groups.includes(group) ? group : activeGroup;
    for (const file of opened) addFile(destination, file, preview);
  }).catch((error: unknown): void => { status.textContent = `Could not open files: ${String(error)}`; });
  fileInput.value = '';
});
function split(direction: 'row' | 'column'): void {
  splitGroup(activeGroup, direction, false);
}
function closeGroup(): void {
  if (groups.length === 1) return;
  const group: Group = activeGroup;
  const destination: Group = groups.find((item: Group): boolean => item !== group) as Group;
  for (const tab of [...group.tabs]) moveTab(group, destination, tab, null);
  removeGroup(group);
  focusGroup(destination);
}
function captureLayout(node: Element): LayoutState {
  const group: Group | undefined = groups.find((item: Group): boolean => item.root === node);
  if (group) {
    return {
      t: group.tabs.map((tab: Tab): [string, number] => [tab.name, (dirty(tab) ? 1 : 0) | (tab.preview ? 2 : 0)]),
      a: group.active ? group.tabs.indexOf(group.active) : -1,
      f: group === activeGroup,
    };
  }
  if (!(node instanceof HTMLElement) || !node.classList.contains('split')) throw new Error('Invalid layout node');
  const children: HTMLElement[] = Array.from(node.children).filter((child: Element): child is HTMLElement => child instanceof HTMLElement && !child.classList.contains('divider'));
  if (children.length !== 2) throw new Error('Invalid split');
  const first: HTMLElement = children[0];
  const second: HTMLElement = children[1];
  const row: boolean = node.style.flexDirection === 'row';
  const firstRect: DOMRect = first.getBoundingClientRect();
  const secondRect: DOMRect = second.getBoundingClientRect();
  const firstSize: number = row ? firstRect.width : firstRect.height;
  const secondSize: number = row ? secondRect.width : secondRect.height;
  const percentage: number = firstSize + secondSize > 0 ? Math.round(100 * firstSize / (firstSize + secondSize)) : 50;
  return { d: row ? 'r' : 'c', p: percentage, c: [captureLayout(first), captureLayout(second)] };
}

function exportState(): void {
  try {
    const root: Element | null = groupsElement.firstElementChild;
    if (!root) throw new Error('Missing layout');
    const state: EditorState = { v: 2, m: __APP_MODE__, b: __BUILD_TIME__, w: [window.innerWidth, window.innerHeight], l: captureLayout(root) };
    downloadFile('editor-state.json', serializeState(state), 'application/json');
    status.textContent = 'State exported. It includes filenames, but not file contents.';
  } catch (error: unknown) {
    status.textContent = `Could not export state: ${String(error)}`;
  }
}
window.addEventListener('beforeunload', (event: BeforeUnloadEvent): void => {
  if (groups.some((group: Group): boolean => group.tabs.some(dirty))) event.preventDefault();
  const bridge: PiBridge | null = getPiBridge();
  if (bridge) {
    for (const group of groups) for (const tab of group.tabs) {
      if (tab.kind === 'pi' && tab.sessionId !== null) void bridge.close(tab.sessionId);
    }
  }
});
