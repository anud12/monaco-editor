import Ajv from 'ajv';
import schema from './state.schema.json';

// Tab flags: bit 0 = modified, bit 1 = preview.
export interface GroupState { t: [string, number][]; a: number; f: boolean }
export interface SplitState { d: 'r' | 'c'; p: number; c: [LayoutState, LayoutState] }
export type LayoutState = GroupState | SplitState;
export interface EditorState { v: 2; m: 'web' | 'desktop'; b: string; w: [number, number]; l: LayoutState }

const ajv: Ajv = new Ajv();
const validate = ajv.compile<EditorState>(schema);

export function serializeState(state: EditorState): string {
  if (!validate(state)) throw new Error(`Invalid editor state: ${ajv.errorsText(validate.errors)}`);
  return JSON.stringify(state);
}
