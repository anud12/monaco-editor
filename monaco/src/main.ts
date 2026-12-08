import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import CssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import TsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';
import { downloadFile, readFiles, type OpenedFile } from './files';
import { serializeState, type EditorState, type LayoutState } from './state';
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
  name: string;
  model: monaco.editor.ITextModel;
  savedVersion: number;
  viewState: monaco.editor.ICodeEditorViewState | null;
  preview: boolean;
}
interface Group {
  root: HTMLDivElement;
  tabsElement: HTMLDivElement;
  editorElement: HTMLDivElement;
  editor: monaco.editor.IStandaloneCodeEditor;
  emptyModel: monaco.editor.ITextModel;
  tabs: FileTab[];
  active: FileTab | null;
}

const groupsElement: HTMLElement = element('groups', HTMLElement);
const fileInput: HTMLInputElement = element('file-input', HTMLInputElement);
const status: HTMLElement = element('status', HTMLElement);
const groups: Group[] = [];
let activeGroup: Group;
let nextId: number = 0;
let nextGroupId: number = 0;
let dragged: { tab: FileTab; group: Group } | null = null;
let openingPreview: boolean = false;

function dirty(tab: FileTab): boolean {
  return tab.model.getAlternativeVersionId() !== tab.savedVersion;
}

function focusGroup(group: Group): void {
  activeGroup = group;
  for (const item of groups) item.root.classList.toggle('focused', item === group);
  status.textContent = group.active?.name ?? 'Open a file to begin.';
}

function activate(group: Group, tab: FileTab): void {
  if (group.active && group.active !== tab) group.active.viewState = group.editor.saveViewState();
  group.active = tab;
  group.editor.updateOptions({ readOnly: false });
  group.editor.setModel(tab.model);
  if (tab.viewState) group.editor.restoreViewState(tab.viewState);
  focusGroup(group);
  group.editor.focus();
  renderTabs(group);
}

function removeTab(group: Group, tab: FileTab): void {
  const index: number = group.tabs.indexOf(tab);
  if (index < 0) return;
  group.tabs.splice(index, 1);
  if (group.active === tab) {
    tab.viewState = group.editor.saveViewState();
    group.active = null;
    group.editor.setModel(group.emptyModel);
    group.editor.updateOptions({ readOnly: true });
    const next: FileTab | undefined = group.tabs[Math.min(index, group.tabs.length - 1)];
    if (next) activate(group, next);
    else if (activeGroup === group) focusGroup(group);
  }
  renderTabs(group);
}

function closeTab(group: Group, tab: FileTab): void {
  if (dirty(tab) && !window.confirm(`Discard unsaved changes to ${tab.name}?`)) return;
  removeTab(group, tab);
  tab.model.dispose();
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

function moveTab(source: Group, target: Group, tab: FileTab, targetTab: FileTab | null): void {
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
    select.addEventListener('dblclick', (): void => { tab.preview = false; renderTabs(group); });
    const pin: HTMLButtonElement = document.createElement('button');
    pin.type = 'button';
    pin.className = 'pin';
    pin.textContent = tab.preview ? '◇' : '◆';
    pin.setAttribute('aria-label', `${tab.preview ? 'Pin' : 'Make preview'} ${tab.name}`);
    pin.disabled = dirty(tab);
    pin.addEventListener('click', (): void => {
      if (tab.preview) tab.preview = false;
      else {
        const existing: FileTab | undefined = group.tabs.find((item: FileTab): boolean => item.preview && item !== tab);
        if (existing) { removeTab(group, existing); existing.model.dispose(); }
        tab.preview = true;
      }
      renderTabs(group);
    });
    const close: HTMLButtonElement = document.createElement('button');
    close.type = 'button';
    close.className = 'close';
    close.textContent = '×';
    close.setAttribute('aria-label', `Close ${tab.name}`);
    close.addEventListener('click', (): void => closeTab(group, tab));
    wrapper.append(select, pin, close);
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
  const commands: [string, string, () => void][] = [
    ['open', 'File: Open Files', (): void => openFiles(false)],
    ['preview', 'File: Open Preview', (): void => openFiles(true)],
    ['split-right', 'View: Split Right', (): void => split('row')],
    ['split-down', 'View: Split Down', (): void => split('column')],
    ['close-group', 'View: Close Group', closeGroup],
    ['export-state', 'Diagnostics: Export State', exportState],
  ];
  for (const [id, label, run] of commands) {
    editor.addAction({ id: `app.${id}`, label, run: (): void => {
      focusGroup(group);
      run();
    } });
  }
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
    const source: { tab: FileTab; group: Group } = dragged;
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

function addFile(group: Group, file: OpenedFile, preview: boolean): void {
  if (preview) {
    const existing: FileTab | undefined = group.tabs.find((item: FileTab): boolean => item.preview);
    if (existing) { removeTab(group, existing); existing.model.dispose(); }
  }
  const uri: monaco.Uri = monaco.Uri.from({ scheme: 'inmemory', path: `/${nextId++}/${file.name}` });
  const language: string | undefined = monaco.languages.getLanguages().find((item: monaco.languages.ILanguageExtensionPoint): boolean =>
    item.extensions?.some((extension: string): boolean => file.name.toLowerCase().endsWith(extension.toLowerCase())) ?? false,
  )?.id;
  const model: monaco.editor.ITextModel = monaco.editor.createModel(file.content, language, uri);
  const tab: FileTab = { name: file.name, model, savedVersion: model.getAlternativeVersionId(), viewState: null, preview };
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
  while (groups.some((group: Group): boolean => group.tabs.some((tab: FileTab): boolean => tab.name === name))) name = `${base} ${++suffix}`;
  addFile(activeGroup, { name, content: '' }, false);

}
element('new-file', HTMLButtonElement).addEventListener('click', (): void => newFile());
element('new-text', HTMLButtonElement).addEventListener('click', (): void => newFile());
element('open-file', HTMLButtonElement).addEventListener('click', (): void => openFiles(false));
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
  activeGroup.editor.focus();
  activeGroup.editor.trigger('toolbar', 'editor.action.quickCommand', null);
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
      t: group.tabs.map((tab: FileTab): [string, number] => [tab.name, (dirty(tab) ? 1 : 0) | (tab.preview ? 2 : 0)]),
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
});
