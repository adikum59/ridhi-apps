'use client';
/* CRO "Drop points" (owner, 7-8 Dec 2026): where visitors drop between being seen and buying, shown as step cards on
 * top and a page grid below (docs/plans/cro-drop-points.md section 5). Every figure and every "worse than usual" mark
 * comes from /api/cro/drop-points (modules/cro/drop_funnel.py); this file only lays it out. */
import { fmtInt } from '../lib/format';
import { DROP_STATE, DROP_STEPS, SEEN_SOURCES, lostText, ordersVsUsual, pct } from '../lib/cro';
import { Button, Card } from './ui';
import { Icon } from './Icon';

const STEP_KEYS = Object.keys(DROP_STEPS);

/** The funnel as cards: Seen, Visits, then one card per step, the step furthest below its usual outlined. */
export function StepCards({ funnel, seenNote }) {
    const lines = SEEN_SOURCES.filter((l) => funnel.seen?.[l.key]);
    // Seen takes two columns only when both sources have figures, so no card is left half empty.
    return (<div className={`drop-steps${lines.length === 2 ? ' seen-wide' : ''}`}>
      <SeenCard seen={funnel.seen} lines={lines} note={seenNote}/>
      <VisitsCard v={funnel.visits}/>
      {funnel.steps.map((s) => <StepCard key={s.key} s={s} worst={s.key === funnel.worst}/>)}
    </div>);
}

function StepCard({ s, worst }) {
    const step = DROP_STEPS[s.key];
    const state = DROP_STATE[s.state] ?? DROP_STATE.usual;
    const lost = lostText(s.lost, step.unit);
    return (<div className={`cro-vital drop-step ${state.tint}${worst ? ' drop-worst' : ''}`}>
      <div className="top"><span>{step.label}</span>{worst ? <span className="lane-chip poor">Biggest drop</span> : null}</div>
      <span className="v num">{pct(s.rate, 1)}</span>
      <span className="s">{step.of} · {fmtInt(s.count)} {step.unit}</span>
      <span className="s">Usual {pct(s.usual_rate, 1)} · last year {pct(s.last_year_rate, 1)}</span>
      <span className={`s strong${s.state === 'worse' ? ' down' : s.state === 'better' ? ' up' : ''}`}>{lost ?? state.label}</span>
    </div>);
}

function VisitsCard({ v }) {
    return (<div className="cro-vital drop-step">
      <div className="top"><span>Visits</span></div>
      <span className="v num">{fmtInt(v.count)}</span>
      <span className="s">{fmtInt(v.per_day)} a day</span>
      <span className="s">Usual {fmtInt(v.usual_per_day)} a day · last year {fmtInt(v.last_year_per_day)}</span>
    </div>);
}

/** Seen: impressions from Google search (blog pages) and Meta ads, and how many of those showings brought a visit. */
function SeenCard({ seen, lines, note }) {
    return (<div className="cro-vital drop-step drop-seen">
      <div className="top"><span>Seen</span></div>
      {lines.length ? (<div className="drop-seen-lines">{lines.map((l) => {
          const s = seen[l.key];
          const state = DROP_STATE[s.state] ?? DROP_STATE.usual;
          return (<div key={l.key} className="drop-seen-line">
            <span className="s strong">{l.label}</span>
            <span className="num drop-seen-rate">{pct(s.rate, 2)}</span>
            <span className="s">{l.went} of {fmtInt(s.before)} shown</span>
            <span className="s">Usual {pct(s.usual_rate, 2)} · last year {pct(s.last_year_rate, 2)}</span>
            <span className={`s strong${s.state === 'worse' ? ' down' : s.state === 'better' ? ' up' : ''}`}>{lostText(s.lost, 'visits') ?? state.label}</span>
          </div>);
      })}</div>) : <span className="s">{note}</span>}
      <span className="s muted">Impressions count showings, not people.</span>
    </div>);
}

const CELL_TINT = { worse: 'drop-poor', better: 'drop-good' };

/** Landing pages worst first: each step's rate tinted against the page's own usual; picking a row shows its funnel. */
export function PageGrid({ d, picked, onPick, onOffset }) {
    const ga4 = d.pages.find((p) => p.ga4)?.ga4;
    return (<Card title="Pages, worst first" flush
      sub={`Orders lost against each page's own usual · pick a page to see its funnel above · pages under ${fmtInt(d.min_visits)} visits are left out (${fmtInt(d.left_out)})${ga4 ? ` · GA4 has ${ga4.days} of these ${ga4.of_days} days` : ''}`}>
      <div className="table-wrap"><table className="t compact drop-grid">
        <thead><tr>
          <th>Page</th><th className="r">Visits</th>
          {STEP_KEYS.map((k) => <th key={k} className="r">{DROP_STEPS[k].label}</th>)}
          <th className="r">Orders vs usual</th>
          <th className="r" title="From GA4: visits engaged, people who scrolled 90% of the page, seconds engaged per visit">GA4: engaged · scrolled · time</th>
        </tr></thead>
        <tbody>{d.pages.map((p) => (<tr key={p.path} className={picked === p.path ? 'drop-picked' : undefined}>
          <td style={{ maxWidth: 280 }}>
            <button type="button" className="link-btn lp-path" title={p.path} aria-pressed={picked === p.path} onClick={() => onPick(p)}>{p.path === '/' ? '/ (homepage)' : p.path}</button>
            <span className="lane-chip plain">{p.page_type}</span>
          </td>
          <td className="r num">{fmtInt(p.visits.count)}</td>
          {p.steps.map((s) => (<td key={s.key} className={`r lp-cell ${CELL_TINT[s.state] ?? ''}`} title={DROP_STATE[s.state]?.label}>
            <b className="num">{pct(s.rate, 1)}</b><span className="muted xs">usual {pct(s.usual_rate, 1)}</span>
          </td>))}
          <td className={`r num${p.orders_lost > 0 ? ' down' : p.orders_lost < 0 ? ' up' : ''}`}>{ordersVsUsual(p.orders_lost)}</td>
          <td className="r num nowrap">{p.ga4 ? `${pct(p.ga4.engaged_pct, 0)} · ${pct(p.ga4.scrolled_pct, 0)} · ${fmtInt(p.ga4.seconds_per_visit)} s` : '—'}</td>
        </tr>))}</tbody>
      </table></div>
      {d.total_pages > d.pages.length || d.offset > 0 ? (<div className="card-foot pager">
        <span className="muted small">{fmtInt(d.offset + 1)}–{fmtInt(d.offset + d.pages.length)} of {fmtInt(d.total_pages)}</span>
        <span className="spacer"/>
        <Button size="sm" icon="chevronLeft" disabled={d.offset === 0} onClick={() => onOffset(Math.max(0, d.offset - d.page_size))}>Previous</Button>
        <Button size="sm" disabled={d.offset + d.pages.length >= d.total_pages} onClick={() => onOffset(d.offset + d.page_size)}>Next <Icon name="chevronRight" size="sm"/></Button>
      </div>) : null}
    </Card>);
}
