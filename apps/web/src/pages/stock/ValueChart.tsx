import { useId, useRef, useState, type MouseEvent } from 'react';
import { formatDay } from '../../ui/dates.js';
import { Table } from '../../ui/index.js';
import { naira } from '../money/common.js';

// An asset's value over time (docs/04 A8): one line, labelled directly at its start and end,
// no gridlines, a crosshair with the value under the pointer, and the same figures as a table.
// Positions on the screen are worked out in floating point; the figures shown are the kobo.

interface Point {
  readonly on: string;
  readonly nbvKobo: bigint;
}

const WIDTH = 640;
const HEIGHT = 200;
const PAD = { top: 28, right: 16, bottom: 28, left: 16 };

const dayNumber = (iso: string) =>
  Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));

export function ValueChart({ series, label }: { series: readonly Point[]; label: string }) {
  const titleId = useId();
  const box = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const first = series[0]!;
  const last = series[series.length - 1]!;
  const start = dayNumber(first.on);
  const span = Math.max(dayNumber(last.on) - start, 1);
  const top = series.reduce((max, point) => (point.nbvKobo > max ? point.nbvKobo : max), 1n);
  const x = (point: Point) =>
    PAD.left + ((dayNumber(point.on) - start) / span) * (WIDTH - PAD.left - PAD.right);
  const y = (point: Point) =>
    PAD.top + (1 - Number(point.nbvKobo) / Number(top)) * (HEIGHT - PAD.top - PAD.bottom);
  const path = series
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${x(point)},${y(point)}`)
    .join(' ');
  const baseline = HEIGHT - PAD.bottom;

  function onMove(event: MouseEvent<SVGRectElement>) {
    const svg = box.current;
    if (svg === null) return;
    const rect = svg.getBoundingClientRect();
    const at = ((event.clientX - rect.left) / rect.width) * WIDTH;
    let nearest = 0;
    series.forEach((point, index) => {
      if (Math.abs(x(point) - at) < Math.abs(x(series[nearest]!) - at)) nearest = index;
    });
    setHover(nearest);
  }

  const shown = hover === null ? null : series[hover]!;
  // A long life has hundreds of month ends: the table keeps the start, each December and the end.
  const rows = series.filter(
    (point, index) => index === 0 || index === series.length - 1 || point.on.slice(5) === '12-31',
  );

  return (
    <figure className="value-chart">
      <div className="value-chart__plot">
        <svg
          ref={box}
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          role="img"
          aria-labelledby={titleId}
          className="value-chart__svg"
        >
          <title id={titleId}>
            {label}: {naira(first.nbvKobo)} on {formatDay(first.on)}, {naira(last.nbvKobo)} on{' '}
            {formatDay(last.on)}.
          </title>
          <line
            className="value-chart__axis"
            x1={PAD.left}
            x2={WIDTH - PAD.right}
            y1={baseline}
            y2={baseline}
          />
          <path className="value-chart__line" d={path} />
          <circle className="value-chart__dot" cx={x(first)} cy={y(first)} r={4} />
          <circle className="value-chart__dot" cx={x(last)} cy={y(last)} r={4} />
          <text className="value-chart__label" x={x(first)} y={y(first) - 10} textAnchor="start">
            {naira(first.nbvKobo)}
          </text>
          {series.length > 1 && (
            <text className="value-chart__label" x={x(last)} y={y(last) - 10} textAnchor="end">
              {naira(last.nbvKobo)}
            </text>
          )}
          <text className="value-chart__date" x={PAD.left} y={HEIGHT - 8} textAnchor="start">
            {formatDay(first.on)}
          </text>
          {series.length > 1 && (
            <text
              className="value-chart__date"
              x={WIDTH - PAD.right}
              y={HEIGHT - 8}
              textAnchor="end"
            >
              {formatDay(last.on)}
            </text>
          )}
          {shown !== null && (
            <>
              <line
                className="value-chart__cross"
                x1={x(shown)}
                x2={x(shown)}
                y1={PAD.top}
                y2={baseline}
              />
              <circle
                className="value-chart__dot value-chart__dot--hover"
                cx={x(shown)}
                cy={y(shown)}
                r={5}
              />
            </>
          )}
          <rect
            className="value-chart__hit"
            x={0}
            y={0}
            width={WIDTH}
            height={HEIGHT}
            onMouseMove={onMove}
            onMouseLeave={() => setHover(null)}
          />
        </svg>
        {shown !== null && (
          <div
            className="value-chart__tip"
            style={{ left: `${(x(shown) / WIDTH) * 100}%` }}
            role="status"
          >
            <span>{formatDay(shown.on)}</span>
            <span className="money">{naira(shown.nbvKobo)}</span>
          </div>
        )}
      </div>
      <details className="value-chart__table">
        <summary>Show as a table</summary>
        <Table
          caption={`${label}, at the start, each year end and the date chosen`}
          hideCaption
          dense
          rows={rows}
          rowKey={(point) => point.on}
          columns={[
            { key: 'on', header: 'Date', cell: (point) => formatDay(point.on) },
            { key: 'value', header: 'Value', money: true, cell: (point) => naira(point.nbvKobo) },
          ]}
        />
      </details>
    </figure>
  );
}
