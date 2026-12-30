/** A verificação de todos os mapas: botão, andamento, lista do que ver e barra de visita. */
import { t } from '../i18n';
import type { MessageKey } from '../i18n';
import type { Issue, SurveyResult } from '../voxel/survey';
import { byId } from './dom';

export interface Stop {
  key: string;
  x: number;
  y: number;
  label: string;
}

export interface SurveyHandlers {
  /** Este jogo pode ser visto em 3D? */
  available(): boolean;
  run(onProgress: (done: number, total: number) => void, stopped: () => boolean): Promise<SurveyResult | null>;
  /** Todos os mapas, para passear por eles. */
  places(): Stop[];
  visit(stop: Stop): boolean;
  leave(): void;
  save(result: SurveyResult): void;
}

const SHOWN = 40;

export class SurveyPanel {
  private readonly box = byId('survey');
  private readonly bar = byId<HTMLProgressElement>('survey-bar');
  private readonly line = byId('survey-line');
  private readonly list = byId('survey-list');
  private readonly start = byId<HTMLButtonElement>('survey-run');
  private readonly saveButton = byId<HTMLButtonElement>('survey-save');
  private result: SurveyResult | null = null;
  private stops: Stop[] = [];
  private at = 0;
  private running = false;
  private stop = false;

  constructor(private readonly h: SurveyHandlers) {
    this.start.addEventListener('click', () => (this.running ? (this.stop = true) : void this.run()));
    this.saveButton.addEventListener('click', () => this.result && this.h.save(this.result));
    byId('survey-browse').addEventListener('click', () => this.travel(this.h.places(), 0));
    byId('visit-prev').addEventListener('click', () => this.go(this.at - 1));
    byId('visit-next').addEventListener('click', () => this.go(this.at + 1));
    byId('visit-close').addEventListener('click', () => this.h.leave());
  }

  /** Outro jogo: o que se sabia era do anterior. */
  reset(): void {
    this.stop = true;
    this.result = null;
    this.line.textContent = '';
    this.list.replaceChildren();
    this.saveButton.hidden = true;
  }

  refresh(): void {
    this.box.hidden = !this.h.available();
  }

  showBar(shown: boolean): void {
    byId('visit').hidden = !shown;
  }

  private async run(): Promise<void> {
    this.reset();
    this.stop = false;
    this.running = true;
    this.start.textContent = t('survey.stop');
    this.bar.hidden = false;
    this.bar.removeAttribute('value');
    try {
      const result = await this.h.run(
        (done, total) => {
          this.bar.max = total;
          this.bar.value = done;
          this.line.textContent = t('survey.progress', { n: done, total });
        },
        () => this.stop,
      );
      if (result) this.show(result);
      else this.line.textContent = t('survey.stopped');
    } catch (error) {
      console.error('verificação', error);
      this.line.textContent = t('survey.failed');
    } finally {
      this.running = false;
      this.bar.hidden = true;
      this.start.textContent = t('survey.run');
    }
  }

  private show(result: SurveyResult): void {
    this.result = result;
    const clean = result.maps.filter((m) => m.findings.length === 0).length;
    this.line.textContent = t(result.issues.length ? 'survey.done' : 'survey.clean', { maps: result.maps.length, clean, issues: result.issues.length, s: result.seconds });
    this.saveButton.hidden = false;
    this.list.replaceChildren(
      ...result.issues.slice(0, SHOWN).map((issue) => {
        const li = document.createElement('li');
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn';
        b.textContent = this.label(issue);
        b.addEventListener('click', () => this.travel(issue.places.map((p) => ({ ...p, label: t(`fault.${issue.fault}` as MessageKey) })), 0));
        li.append(b);
        return li;
      }),
    );
  }

  private label(issue: Issue): string {
    const what = t(`fault.${issue.fault}` as MessageKey);
    const where = t('survey.map', { key: issue.places[0]!.key });
    return issue.places.length > 1 ? t('survey.times', { what, where, n: issue.places.length }) : `${what}: ${where}`;
  }

  private travel(stops: Stop[], at: number): void {
    if (!stops.length) return;
    this.stops = stops;
    this.go(at);
  }

  private go(at: number): void {
    const n = this.stops.length;
    this.at = ((at % n) + n) % n;
    const stop = this.stops[this.at]!;
    if (!this.h.visit(stop)) return;
    const where = t('visit.at', { key: stop.key, n: this.at + 1, total: n });
    byId('visit-text').textContent = stop.label ? `${stop.label}. ${where}` : where;
    for (const id of ['visit-prev', 'visit-next']) byId<HTMLButtonElement>(id).disabled = n < 2;
  }
}
