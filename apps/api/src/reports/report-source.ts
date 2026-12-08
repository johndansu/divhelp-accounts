import type { ReportSource, Row } from '@divhelp/reports';
import pg from 'pg';

const DATE = 1082;
const TIMESTAMP = 1114;
const TIMESTAMPTZ = 1184;

/** "2026-11-27 10:00:00.123+00" as ISO text, "2026-11-27T10:00:00.123Z". */
function isoStamp(value: string): string {
  const withT = value.replace(' ', 'T');
  const zoned = /[+-]\d\d$/.test(withT) ? `${withT}:00` : withT;
  return new Date(zoned).toISOString();
}

/**
 * The reports read the server's database through the same small interface as the office
 * PC's copy (docs/09 §1). Placeholders are `?` there, so they are numbered here; dates stay
 * text ("2026-12-08", never a Date in the server's time zone) and times become ISO text.
 */
export function pgReportSource(pool: pg.Pool): ReportSource {
  const types = {
    getTypeParser(oid: number, format?: 'text' | 'binary') {
      if (oid === DATE) return (value: string) => value;
      if (oid === TIMESTAMP || oid === TIMESTAMPTZ) return isoStamp;
      return pg.types.getTypeParser(oid, format);
    },
  } as pg.CustomTypesConfig;
  return {
    async all(sql: string, params: readonly unknown[] = []): Promise<Row[]> {
      let index = 0;
      const text = sql.replace(/\?/g, () => `$${++index}`);
      const result = await pool.query({ text, values: [...params], types });
      return result.rows as Row[];
    },
  };
}
