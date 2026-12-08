import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import CssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import TsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';
import { downloadFile, readFiles, type OpenedFile } from './files';
import { serializeState, type EditorState, type LayoutState } from './state';
import { getPiBridge, isDesktopMode, PiConversation, PI_STATUS_TEXT } from './pi';
import type { PiBridge, PiLaunchResult, PiSendResult } from './pi-protocol';
import './style.css';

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
  outputModel: monaco.editor.ITextModel;
  promptModel: monaco.editor.ITextModel;
  outputEditor: monaco.editor.IStandaloneCodeEditor;
  promptEditor: monaco.editor.IStandaloneCodeEditor;
  sendButton: HTMLButtonElement;
  statusElement: HTMLElement;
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
      if (group.active === tab) { tab.outputEditor.layout(); tab.promptEditor.layout(); }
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
  tab.sendButton.disabled = tab.sessionId === null || promptEmpty
    || tab.conversation.status === 'launching' || tab.conversation.working;
}

function startPiSession(tab: PiTab, directory: string): void {
  const bridge: PiBridge | null = getPiBridge();
  if (!bridge) return;
  const previous: string | null = tab.sessionId;
  tab.sessionId = null;
  tab.conversation.detach();
  tab.directoryElement.textContent = directory;
  if (previous !== null) tab.outputModel.setValue('');
  tab.conversation.begin(directory, previous !== null);
  updatePiSend(tab);
  const launch = (): void => {
    void bridge.launch(directory).then((result: PiLaunchResult): void => {
      if (tab.closing || tab.sessionId !== null) {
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
    }).catch((error: unknown): void => {
      if (tab.closing || tab.sessionId !== null) return;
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
  if (prompt.length === 0 || tab.conversation.working || tab.conversation.status === 'launching') return;
  tab.conversation.noteUserPrompt(prompt);
  tab.promptModel.setValue('');
  tab.conversation.markSubmitted();
  updatePiSend(tab);
  const result: PiSendResult = await bridge.send(tab.sessionId, prompt).catch((error: unknown): PiSendResult => ({ ok: false, error: String(error) }));
  if (tab.closing || tab.sessionId === null) return;
  if (!result.ok) {
    tab.conversation.handle({ type: 'prompt-rejected', prompt, error: `Could not send the prompt: ${result.error}` });
    updatePiSend(tab);
  }
}

function disposePiTab(tab: PiTab): void {
  tab.closing = true;
  const bridge: PiBridge | null = getPiBridge();
  const sessionId: string | null = tab.sessionId;
  tab.sessionId = null;
  if (bridge && sessionId) void bridge.close(sessionId);
  tab.conversation.detach();
  tab.outputEditor.dispose();
  tab.promptEditor.dispose();
  tab.outputModel.dispose();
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
  const outputElement: HTMLDivElement = document.createElement('div');
  outputElement.className = 'pi-output';
  const promptElement: HTMLDivElement = document.createElement('div');
  promptElement.className = 'pi-prompt';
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
  actions.append(sendButton, statusElement);
  container.append(directoryRow, outputElement, promptElement, actions);
  group.root.append(container);
  const outputModel: monaco.editor.ITextModel = monaco.editor.createModel('', 'plaintext', monaco.Uri.from({ scheme: 'inmemory', path: `/pi-output/${nextId++}` }));
  const promptModel: monaco.editor.ITextModel = monaco.editor.createModel('', 'plaintext', monaco.Uri.from({ scheme: 'inmemory', path: `/pi-prompt/${nextId++}` }));
  const outputEditor: monaco.editor.IStandaloneCodeEditor = monaco.editor.create(outputElement, { model: outputModel, readOnly: true, theme: 'app-theme', automaticLayout: true, wordWrap: 'on', minimap: { enabled: false } });
  const promptEditor: monaco.editor.IStandaloneCodeEditor = monaco.editor.create(promptElement, { model: promptModel, theme: 'app-theme', automaticLayout: true, wordWrap: 'on', minimap: { enabled: false } });
  registerGroupActions(promptEditor, (): Group => groups.find((item: Group): boolean => item.tabs.some((entry: Tab): boolean => entry.kind === 'pi' && entry.container === container)) ?? activeGroup);
  let tail: string | null = null;
  const committedOutput = (): string => {
    const current: string = outputModel.getValue();
    if (tail === null || !current.endsWith(tail)) return current;
    const prefix: string = current.slice(0, -tail.length);
    return prefix.endsWith('\n') ? prefix.slice(0, -1) : prefix;
  };
  const renderOutput = (committed: string): void => {
    outputModel.setValue([committed, tail].filter((part): part is string => part !== null && part !== '').join('\n'));
  };
  const tab: PiTab = {
    kind: 'pi', name, preview: false, container, directoryElement, folderButton,
    outputModel, promptModel, outputEditor, promptEditor, sendButton, statusElement,
    conversation: new PiConversation(
      (lines: string[]): void => {
        const text: string = lines.join('\n');
        const current: string = committedOutput();
        renderOutput(current === '' ? text : `${current}\n${text}`);
      },
      (text: string): void => { statusElement.textContent = text; updatePiSend(tab); },
      (value: string | null): void => {
        const current: string = committedOutput();
        tail = value;
        renderOutput(current);
      },
    ),
    sessionId: null,
    closing: false,
  };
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
      statusElement.textContent = `Could not open the folder picker: ${String(error)}`;
    }).finally((): void => { folderButton.disabled = tab.closing; });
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
