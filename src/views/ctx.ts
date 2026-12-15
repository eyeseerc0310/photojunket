import type { Session } from '../edit/session';
import type { Stage, StageTool } from './stage';
import type { Renderer } from '../gl/renderer';
import { type Settings, type Field, getPath, clone } from '../edit/settings';
import { slider } from '../ui/controls';

export interface Ctx {
  session: Session;
  stage: Stage;
  renderer: Renderer;
  setTool(t: StageTool | null): void;
  binds: (() => void)[];
  openTool(id: string): void;
}

/** Copy `s` changing one value, sharing everything else (cheap for live drags). */
export function withPath(s: Settings, path: string, v: any): Settings {
  const ks = path.split('.');
  const root: any = { ...s };
  let o = root;
  for (let i = 0; i < ks.length - 1; i++) {
    const cur = o[ks[i]];
    o[ks[i]] = Array.isArray(cur) ? [...cur] : { ...cur };
    o = o[ks[i]];
  }
  o[ks[ks.length - 1]] = v;
  return root;
}

export function fieldSlider(ctx: Ctx, f: Field, extra: Partial<Parameters<typeof slider>[0]> = {}) {
  const sl = slider({
    label: f.label, min: f.min, max: f.max, step: f.step, fmt: f.fmt, help: f.help, centre: f.centre, def: f.def,
    value: getPath(ctx.session.s, f.path),
    onInput: (v) => ctx.session.preview(withPath(ctx.session.s, f.path, v)),
    onCommit: (v) => ctx.session.commit(withPath(ctx.session.s, f.path, v)),
    ...extra,
  });
  ctx.binds.push(() => sl.set(getPath(ctx.session.s, f.path)));
  return sl;
}

export const cloneS = clone;
