import {
  assetsValue,
  averageCostKobo,
  netBookValue,
  parseAvgCost,
  stockAsOf,
  stockValue,
  stockValueTotal,
  sumKobo,
  type AssetInput,
  type StockState,
} from '@divhelp/accounting';
import type { ReportParams } from './catalogue.js';
import type { RunContext } from './fees.js';
import { big, flag, text, textOrNull, type ReportSource } from './source.js';
import { countRows, type Cell, type ReportTable, type ReportView } from './view.js';
import { dayWords } from './words.js';

/** docs/09 2.10, rules §13 and §15 "Stock value": every item on the date. */
export async function stock(
  source: ReportSource,
  params: ReportParams,
  context: RunContext,
): Promise<ReportView> {
  const asOf = params.asOf ?? context.today;
  const items = await source.all(
    `SELECT id, name, unit, selling_price_kobo, reorder_level, qty_on_hand, avg_cost_kobo
       FROM inventory_items ORDER BY name`,
  );
  // Today the items' own figures are the stock (as on the dashboard); an earlier date is
  // worked out from each movement's quantity and average after it.
  const past = asOf < context.today;
  const movements = past
    ? await source.all(
        `SELECT item_id, posted_on, qty_after, avg_cost_after FROM stock_movements
          WHERE posted_on <= ? ORDER BY posted_on, created_at, id`,
        [asOf],
      )
    : [];
  const stateOf = (item: Readonly<Record<string, unknown>>): StockState =>
    past
      ? stockAsOf(
          movements
            .filter(
              (move) => text(move.item_id) === text(item.id) && textOrNull(move.qty_after) !== null,
            )
            .map((move) => ({
              postedOn: text(move.posted_on).slice(0, 10),
              qtyAfter: big(move.qty_after),
              avgCost4After: parseAvgCost(text(move.avg_cost_after) || '0'),
            })),
          asOf,
        )
      : {
          qtyOnHand: big(item.qty_on_hand),
          avgCost4: parseAvgCost(text(item.avg_cost_kobo) || '0'),
        };
  const states = items.map((item) => ({ item, state: stateOf(item) }));
  const total = stockValueTotal(states.map(({ state }) => state));
  const tables: ReportTable[] = [
    {
      columns: [
        { label: 'Item', kind: 'text' },
        { label: 'Unit', kind: 'text' },
        { label: 'On hand', kind: 'count' },
        { label: 'Average cost', kind: 'money' },
        { label: 'Value', kind: 'money' },
        { label: 'Selling price', kind: 'money' },
        { label: 'Low', kind: 'text' },
      ],
      rows: states.map(({ item, state }) => [
        text(item.name),
        text(item.unit),
        Number(state.qtyOnHand),
        averageCostKobo(state),
        stockValue(state),
        big(item.selling_price_kobo),
        state.qtyOnHand <= big(item.reorder_level) ? 'Low' : '',
      ]),
      totals: states.length === 0 ? [] : [['Total', null, null, null, total, null, null]],
      empty: 'No stock items yet.',
      note: 'Value is the quantity on hand times the average cost.',
    },
  ];
  return {
    report: 'stock',
    title: 'Stock',
    period: `As of ${dayWords(asOf)}`,
    filters: [],
    tables,
    headlineKobo: total < 0n ? -total : total,
    rowCount: countRows(tables),
  };
}

/** docs/09 2.11, rules §14 and §15 "Asset value": the register on the date. */
export async function assets(
  source: ReportSource,
  params: ReportParams,
  context: RunContext,
): Promise<ReportView> {
  const asOf = params.asOf ?? context.today;
  const rows = await source.all(
    `SELECT a.tag_code, a.name, a.location, a.responsible_person, a.purchased_on, a.cost_kobo,
            a.residual_kobo, a.useful_life_years, a.category_id, c.name AS category, c.depreciates,
            d.disposed_on
       FROM assets a
       JOIN asset_categories c ON c.id = a.category_id
       LEFT JOIN asset_disposals d ON d.asset_id = a.id
      ORDER BY c.name, a.tag_code`,
  );
  const listed = rows
    .filter((row) => text(row.purchased_on).slice(0, 10) <= asOf)
    .filter((row) => params.categoryId === undefined || text(row.category_id) === params.categoryId)
    .map((row) => {
      const disposedOn = textOrNull(row.disposed_on)?.slice(0, 10) ?? null;
      const input: AssetInput = {
        purchasedOn: text(row.purchased_on).slice(0, 10),
        costKobo: big(row.cost_kobo),
        residualKobo: big(row.residual_kobo),
        usefulLifeYears: Number(row.useful_life_years),
        depreciates: flag(row.depreciates),
        disposedOn,
      };
      return { row, input, gone: disposedOn !== null && disposedOn <= asOf };
    })
    .filter((asset) => params.includeDisposed === true || !asset.gone);
  const inUse = listed.filter((asset) => !asset.gone);
  const nbv = (asset: (typeof listed)[number]) =>
    asset.gone ? 0n : netBookValue(asset.input, asOf);
  const categories = [...new Set(listed.map((asset) => text(asset.row.category)))];
  const totalFor = (list: typeof listed): Cell[] => {
    const cost = sumKobo(list.map((asset) => asset.input.costKobo));
    const value = sumKobo(list.map(nbv));
    return [cost, cost - value, value];
  };
  const tables: ReportTable[] = [
    {
      columns: [
        { label: 'Tag', kind: 'code' },
        { label: 'Asset', kind: 'text' },
        { label: 'Category', kind: 'text' },
        { label: 'Location', kind: 'text' },
        { label: 'Responsible', kind: 'text' },
        { label: 'Bought', kind: 'date' },
        { label: 'Cost', kind: 'money' },
        { label: 'Depreciation so far', kind: 'money' },
        { label: 'Value now', kind: 'money' },
      ],
      rows: listed.map((asset) => {
        const value = nbv(asset);
        return [
          text(asset.row.tag_code),
          `${text(asset.row.name)}${asset.gone ? ' (disposed)' : ''}`,
          text(asset.row.category),
          text(asset.row.location),
          text(asset.row.responsible_person),
          asset.input.purchasedOn,
          asset.input.costKobo,
          asset.gone ? null : asset.input.costKobo - value,
          value,
        ];
      }),
      totals:
        listed.length === 0
          ? []
          : [
              ...categories.map(
                (name) =>
                  [
                    name,
                    null,
                    null,
                    null,
                    null,
                    null,
                    ...totalFor(listed.filter((asset) => text(asset.row.category) === name)),
                  ] as Cell[],
              ),
              ['Total', null, null, null, null, null, ...totalFor(listed)],
            ],
      empty: `No assets on the register on ${dayWords(asOf)}.`,
      note: 'Value falls by the same amount each month from the month after purchase. Land never loses value.',
    },
  ];
  return {
    report: 'assets',
    title: 'Asset register',
    period: `As of ${dayWords(asOf)}`,
    filters: [params.includeDisposed === true ? 'Including disposed assets' : 'Assets in use'],
    tables,
    headlineKobo: assetsValue(
      inUse.map((asset) => asset.input),
      asOf,
    ),
    rowCount: countRows(tables),
  };
}
