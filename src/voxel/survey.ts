/**
 * Percorre todos os mapas de um jogo, sem ninguém ter de lá ir, e aponta o que
 * a vista em voxels pode ter percebido mal. Corre no aparelho de quem tem o
 * jogo; o relatório leva números de mapa, de metatile e medidas, nunca imagens.
 */
import { MetatileArt } from './art';
import type { Bus } from './bus';
import { inspect } from './check';
import type { Fault, Finding, Outcome, ShapeNote } from './check';
import type { GameLayout } from './games';
import { readMap, romCells } from './maps';
import type { MapInfo } from './maps';
import { buildRegion } from './region';
import { analyze } from './shapes';
import { decodePalettes, decodeTiles, MetatileTable } from './tileset';

const MAX_GROUPS = 128;
const MAX_MAPS = 256;
const MAX_TYPE = 9;

export interface MapEntry {
  map: MapInfo;
  /** Outros mapas com o mesmo desenho (as casas iguais de uma cidade). */
  twins: string[];
}

/** Todos os mapas do jogo, um por desenho. A ROM não diz quantos são: descobre-se pelos ponteiros. */
export function listMaps(bus: Bus, game: GameLayout): MapEntry[] {
  const lists: number[] = [];
  for (let g = 0; g < MAX_GROUPS; g++) {
    const at = bus.u32(game.mapGroups + g * 4);
    if (at % 4 || !bus.inRom(at, 4) || !bus.inRom(bus.u32(at), 0x1c)) break;
    lists.push(at);
  }
  const bounds = [...lists, game.mapGroups].sort((a, b) => a - b);
  const byLayout = new Map<number, MapEntry>();
  lists.forEach((list, group) => {
    const end = bounds.find((b) => b > list) ?? list + MAX_MAPS * 4;
    for (let num = 0; num < MAX_MAPS && list + num * 4 < end; num++) {
      const header = bus.u32(list + num * 4);
      if (!bus.inRom(header, 0x1c)) break;
      const map = readMap(bus, game, header, `${group}.${num}`);
      if (!map || map.type > MAX_TYPE) continue;
      const known = byLayout.get(map.layout);
      if (known) known.twins.push(map.key);
      else byLayout.set(map.layout, { map, twins: [] });
    }
  });
  return [...byLayout.values()];
}

export interface MapReport {
  key: string;
  twins: number;
  w: number;
  h: number;
  type: number;
  sets: [number, number];
  pieces: Record<string, number>;
  triangles: number;
  ms: number;
  findings: Finding[];
  outcome?: Outcome;
  error?: string;
}

/** Cada objeto diferente do jogo, uma vez, com o sítio onde apareceu primeiro. */
export type ShapeBook = Map<string, ShapeNote & { map: string }>;

export function surveyMap(bus: Bus, game: GameLayout, { map, twins }: MapEntry, book?: ShapeBook): MapReport {
  const t0 = performance.now();
  const report: MapReport = {
    key: map.key, twins: twins.length, w: map.w, h: map.h, type: map.type,
    sets: [map.primary.address, map.secondary.address],
    pieces: {}, triangles: 0, ms: 0, findings: [],
  };
  try {
    const region = buildRegion(bus, game, map, romCells(bus, map), 12);
    const palette = decodePalettes(bus, game, map.primary, map.secondary);
    const art = new MetatileArt(new MetatileTable(bus, game, map.primary, map.secondary), decodeTiles(bus, game, map.primary, map.secondary), palette);
    const { shapes, ...found } = inspect(region, analyze(region, art), art, palette);
    Object.assign(report, found);
    for (const [key, note] of shapes) {
      const set = note.ids.every((id) => id < game.primaryMetatiles) ? map.primary.address : map.secondary.address;
      const known = book?.get(`${set}:${key}`);
      if (known) known.n += note.n;
      else book?.set(`${set}:${key}`, { ...note, map: map.key });
    }
  } catch (error) {
    report.error = error instanceof Error ? error.message : String(error);
    report.findings = [{ fault: 'error', x: map.w >> 1, y: map.h >> 1, size: 1, ids: [] }];
  }
  report.ms = Math.round(performance.now() - t0);
  return report;
}

/** O mesmo problema, com os mesmos metatiles, em todos os sítios onde aparece. */
export interface Issue {
  fault: Fault;
  ids: number[];
  places: { key: string; x: number; y: number }[];
  weight: number;
}

const WEIGHT: Record<Fault, number> = { error: 100, lump: 14, 'wall-gap': 12, 'in-the-way': 10, tower: 9, mismatch: 7, flat: 3, guess: 1 };

export function rankIssues(maps: MapReport[], primaryMetatiles: number): Issue[] {
  const issues = new Map<string, Issue>();
  for (const m of maps) {
    for (const f of m.findings) {
      // um metatile do conjunto primário é o mesmo em todas as cidades
      const set = f.ids.every((id) => id < primaryMetatiles) ? m.sets[0] : m.sets[1];
      const key = f.fault === 'error' ? `${f.fault}|${m.key}` : `${f.fault}|${set}|${[...f.ids].sort((a, b) => a - b).join()}`;
      let issue = issues.get(key);
      if (!issue) issues.set(key, (issue = { fault: f.fault, ids: f.ids, places: [], weight: 0 }));
      issue.places.push({ key: m.key, x: f.x, y: f.y });
      issue.weight = Math.max(issue.weight, WEIGHT[f.fault] * Math.min(6, Math.max(1, f.fault === 'flat' ? f.size / 2 : f.size)));
    }
  }
  const total = (i: Issue) => i.weight * (1 + Math.log2(i.places.length));
  return [...issues.values()].sort((a, b) => total(b) - total(a));
}

export interface SurveyResult {
  game: string;
  maps: MapReport[];
  issues: Issue[];
  shapes: (ShapeNote & { map: string })[];
  seconds: number;
}

/** Faz tudo, um mapa de cada vez, deixando a página respirar. Null se for interrompido. */
export async function survey(bus: Bus, game: GameLayout, onProgress: (done: number, total: number) => void, stopped: () => boolean): Promise<SurveyResult | null> {
  const t0 = performance.now();
  const entries = listMaps(bus, game);
  const maps: MapReport[] = [];
  const book: ShapeBook = new Map();
  let rested = performance.now();
  for (const entry of entries) {
    maps.push(surveyMap(bus, game, entry, book));
    if (performance.now() - rested < 40) continue;
    onProgress(maps.length, entries.length);
    await new Promise((resolve) => setTimeout(resolve));
    if (stopped()) return null;
    rested = performance.now();
  }
  onProgress(maps.length, entries.length);
  return { game: `${game.code} r${game.revision}`, maps, issues: rankIssues(maps, game.primaryMetatiles), shapes: [...book.values()], seconds: Math.round((performance.now() - t0) / 100) / 10 };
}
