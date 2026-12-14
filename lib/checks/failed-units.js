// systemd units in the failed state (`systemctl list-units --failed`), machine-wide. A failed
// timer-driven job shows up here; a merely stopped service does not (that is what the
// `systemd` check with an explicit unit list is for).
import { describeFailure, run, unknown } from './util.js';

const UNIT = /^[A-Za-z0-9:_.\\@-]+$/;

// First column of `systemctl list-units --no-legend --plain` output.
export function parseFailed(text) {
  return String(text).split('\n').map((l) => l.trim().replace(/^[●*×]\s*/u, '').split(/\s+/)[0]).filter((u) => u && UNIT.test(u));
}

const defaultList = ({ signal }) => run('systemctl', ['list-units', '--failed', '--no-legend', '--plain', '--no-pager'], { signal, timeoutMs: 10000 });
const defaultShow = ({ units, signal }) => run('systemctl', ['show', '--no-pager', '-p', 'Id,Result,StateChangeTimestamp', ...units], { signal, timeoutMs: 10000 });

const SHOWN = 5;

// `systemctl show` output: one block of Key=Value lines per unit, blocks separated by an empty line.
// Returns Map(unit -> { result, since }); "Fri 2026-12-12 03:51:10 CET" becomes "2026-12-12 03:51:10 CET".
export function parseShow(text) {
  const out = new Map();
  for (const block of String(text).split(/\n\s*\n/)) {
    const f = {};
    for (const line of block.split('\n')) {
      const i = line.indexOf('=');
      if (i > 0) f[line.slice(0, i)] = line.slice(i + 1).trim();
    }
    if (f.Id) out.set(f.Id, { result: f.Result || undefined, since: f.StateChangeTimestamp ? f.StateChangeTimestamp.replace(/^[A-Za-z]{3}\s+/, '') : undefined });
  }
  return out;
}

// One sentence a person can act on: which units, since when, why, how to look and how to tidy up.
export function describeUnits(units, details = new Map()) {
  const parts = units.slice(0, SHOWN).map((u) => {
    const d = details.get(u);
    const bits = [d?.result, d?.since ? `since ${d.since}` : undefined].filter(Boolean);
    return bits.length ? `${u} (${bits.join(', ')})` : u;
  });
  const more = units.length > SHOWN ? `, +${units.length - SHOWN} more` : '';
  const first = units[0];
  return `systemd ${units.length === 1 ? 'unit' : 'units'} failed: ${parts.join(', ')}${more}. Look: systemctl status ${first}; after fixing: systemctl reset-failed ${first}`;
}

export function createFailedUnitsCheck({ list = defaultList, show = defaultShow } = {}) {
  return {
    name: 'failed-units',
    required: [],
    optional: ['ignore', 'severity'],
    validate(params) {
      const errors = [];
      if (params.ignore !== undefined && (!Array.isArray(params.ignore) || !params.ignore.every((u) => typeof u === 'string' && UNIT.test(u)))) {
        errors.push('ignore must be a list of unit names');
      }
      if (params.severity !== undefined && !['warn', 'crit'].includes(params.severity)) errors.push('severity must be "warn" or "crit"');
      return errors;
    },
    async measure(params, ctx) {
      const r = await list({ signal: ctx?.signal });
      if (r.spawnError || r.timedOut || r.aborted || r.code !== 0) return [unknown('failed', describeFailure('systemctl', r))];
      const ignore = new Set(params.ignore ?? []);
      const units = parseFailed(r.stdout).filter((u) => !ignore.has(u));
      // Details are a bonus: if `show` fails the units are still named (the count is measured).
      let details;
      if (units.length > 0) {
        const s = await show({ units: units.slice(0, SHOWN), signal: ctx?.signal });
        if (s && !s.spawnError && !s.timedOut && !s.aborted && s.code === 0) details = parseShow(s.stdout);
      }
      return [{
        key: 'failed',
        value: units.length,
        unit: 'units',
        status: units.length > 0 ? (params.severity ?? 'warn') : 'ok',
        reason: units.length > 0 ? describeUnits(units, details) : undefined,
      }];
    },
  };
}

export default createFailedUnitsCheck();
