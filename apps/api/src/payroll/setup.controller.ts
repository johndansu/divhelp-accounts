import { rentInForce, sumKobo } from '@divhelp/accounting';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import {
  bankScheduleLayoutRequest,
  DEFAULT_BANK_SCHEDULE_LAYOUT,
  newId,
  payComponentRequest,
  staffPayRequest,
  staffRequest,
  taxTableRequest,
  type StaffRequest,
  type TaxTableRequest,
} from '@divhelp/shared';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { Can, CurrentActor, SignedIn, type Actor } from '../auth/actor.js';
import { writeAudit } from '../audit/audit.js';
import { SecretBox } from '../crypto/secret-box.js';
import { Database, type Tx } from '../db/database.js';
import {
  payComponents,
  payrollRuns,
  payslips,
  schoolSettings,
  staff,
  staffPayComponents,
  staffRents,
  taxBandTables,
} from '../db/schema/index.js';
import { validate } from '../http/validate.js';

// Salaries setup (docs/04 A7 and A11, docs/03: Admin only). Setup is changed online
// (docs/06 §3); the PCs get it at their next sync. Kobo travel as text.

const PAYE_TABLE = 'PAYE';
const PRIVATE = ['bankAccountNumber', 'pensionPin', 'taxId'] as const;

function uniqueClash(error: unknown, message: string): never {
  const cause = (error as { cause?: { code?: string } })?.cause ?? error;
  if ((cause as { code?: string })?.code === '23505') throw new ConflictException(message);
  throw error;
}

/** The staff record as anyone in the office may see it: no private values (rule 14). */
const publicColumns = {
  id: staff.id,
  staffNo: staff.staffNo,
  fullName: staff.fullName,
  phone: staff.phone,
  email: staff.email,
  roleTitle: staff.roleTitle,
  staffType: staff.staffType,
  employedOn: staff.employedOn,
  leftOn: staff.leftOn,
  bankName: staff.bankName,
  bankAccountName: staff.bankAccountName,
  status: staff.status,
};

@Controller('staff')
export class StaffController {
  constructor(
    @Inject(Database) private readonly database: Database,
    @Inject(SecretBox) private readonly box: SecretBox,
  ) {}

  @Get(':id')
  @Can('staff.manage')
  async one(@Param('id', ParseUUIDPipe) id: string) {
    const [member] = await this.database.db
      .select({
        ...publicColumns,
        hasBankAccountNumber: sql<boolean>`${staff.bankAccountNumber} IS NOT NULL`,
        hasPensionPin: sql<boolean>`${staff.pensionPin} IS NOT NULL`,
        hasTaxId: sql<boolean>`${staff.taxId} IS NOT NULL`,
      })
      .from(staff)
      .where(eq(staff.id, id));
    if (member === undefined) throw new NotFoundException('No such staff member.');
    return member;
  }

  /**
   * "Show" on the staff profile (docs/03: Admin and Proprietor, logged). The view is written
   * to the audit log before anything is opened, so it can never go unrecorded.
   */
  @Post(':id/private')
  @Can('staff.view_private')
  async showPrivate(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    const [member] = await this.database.db
      .select({
        bankAccountNumber: staff.bankAccountNumber,
        pensionPin: staff.pensionPin,
        taxId: staff.taxId,
      })
      .from(staff)
      .where(eq(staff.id, id));
    if (member === undefined) throw new NotFoundException('No such staff member.');
    await writeAudit(this.database.db, actor, {
      action: 'view_private',
      entityType: 'staff',
      entityId: id,
      after: { fields: PRIVATE.filter((field) => member[field] !== null) },
    });
    const open = (value: string | null) => (value === null ? null : this.box.open(value));
    return {
      bankAccountNumber: open(member.bankAccountNumber),
      pensionPin: open(member.pensionPin),
      taxId: open(member.taxId),
    };
  }

  @Post()
  @Can('staff.manage')
  async create(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(staffRequest, body);
    const id = newId();
    try {
      await this.database.db.transaction(async (tx) => {
        await tx.insert(staff).values({
          id,
          ...this.plain(input),
          ...this.sealed(input),
          status: input.leftOn === null ? 'active' : 'left',
          createdBy: actor.userId,
          deviceId: actor.deviceId,
        });
        await writeAudit(tx, actor, {
          action: 'create',
          entityType: 'staff',
          entityId: id,
          after: { ...this.plain(input), private: this.privateTouched(input) },
        });
      });
    } catch (error) {
      uniqueClash(error, 'Another staff member already has this staff number.');
    }
    return { id };
  }

  @Put(':id')
  @Can('staff.manage')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentActor() actor: Actor,
  ) {
    const input = validate(staffRequest, body);
    try {
      await this.database.db.transaction(async (tx) => {
        const [before] = await tx
          .select(publicColumns)
          .from(staff)
          .where(eq(staff.id, id))
          .for('update');
        if (before === undefined) throw new NotFoundException('No such staff member.');
        await tx
          .update(staff)
          .set({
            ...this.plain(input),
            ...this.sealed(input),
            status: input.leftOn === null ? 'active' : 'left',
            updatedAt: new Date(),
            version: sql`${staff.version} + 1`,
          })
          .where(eq(staff.id, id));
        // Which private fields changed is logged; their values never are (rule 14).
        await writeAudit(tx, actor, {
          action: 'update_setup',
          entityType: 'staff',
          entityId: id,
          before,
          after: { ...this.plain(input), private: this.privateTouched(input) },
        });
      });
    } catch (error) {
      uniqueClash(error, 'Another staff member already has this staff number.');
    }
    return { id };
  }

  private plain(input: StaffRequest) {
    return {
      staffNo: input.staffNo,
      fullName: input.fullName,
      phone: input.phone,
      email: input.email,
      roleTitle: input.roleTitle,
      staffType: input.staffType,
      employedOn: input.employedOn,
      leftOn: input.leftOn,
      bankName: input.bankName,
      bankAccountName: input.bankAccountName,
    };
  }

  /** Left out: kept. Empty: cleared. Anything else is sealed before it reaches the database. */
  private sealed(input: StaffRequest) {
    const out: Partial<Record<(typeof PRIVATE)[number] | 'bankAccountLast4', string | null>> = {};
    for (const field of PRIVATE) {
      const value = input[field];
      if (value === undefined) continue;
      out[field] = value === '' ? null : this.box.seal(value);
    }
    // Payslips show the last 4 digits only (rule 14, docs/10): kept apart, in plain text.
    const number = input.bankAccountNumber;
    if (number !== undefined) {
      const digits = number.replace(/\D/g, '');
      out.bankAccountLast4 = digits === '' ? null : digits.slice(-4);
    }
    return out;
  }

  private privateTouched(input: StaffRequest): string[] {
    return PRIVATE.filter((field) => input[field] !== undefined);
  }

  /** One person's pay from a month (docs/04 A7): amounts and switches, kept as history. */
  @Put(':id/pay')
  @Can('staff.manage')
  async setPay(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentActor() actor: Actor,
  ) {
    const input = validate(staffPayRequest, body);
    await this.database.db.transaction(async (tx) => {
      const [member] = await tx.select({ id: staff.id }).from(staff).where(eq(staff.id, id));
      if (member === undefined) throw new NotFoundException('No such staff member.');
      const ids = input.rows.map((row) => row.payComponentId);
      const found = await tx
        .select({ id: payComponents.id, calc: payComponents.calc, name: payComponents.name })
        .from(payComponents)
        .where(inArray(payComponents.id, ids));
      for (const row of input.rows) {
        const component = found.find((item) => item.id === row.payComponentId);
        if (component === undefined) throw new BadRequestException('A pay item is not set up.');
        if (component.calc === 'fixed' && row.enabled && row.amountKobo === null) {
          throw new BadRequestException(`Enter the amount for ${component.name}.`);
        }
        if (component.calc !== 'fixed' && row.amountKobo !== null) {
          throw new BadRequestException(`${component.name} is worked out, so it takes no amount.`);
        }
        await tx.insert(staffPayComponents).values({
          id: newId(),
          staffId: id,
          payComponentId: row.payComponentId,
          amountKobo: row.amountKobo === null ? null : BigInt(row.amountKobo),
          enabled: row.enabled,
          effectiveFromMonth: input.effectiveFromMonth,
          createdBy: actor.userId,
          deviceId: actor.deviceId,
        });
      }
      if (input.yearlyRentKobo !== undefined) {
        await setRent(tx, actor, id, input.effectiveFromMonth, BigInt(input.yearlyRentKobo));
      }
      await writeAudit(tx, actor, {
        action: 'update_setup',
        entityType: 'staff_pay_components',
        entityId: id,
        after: input,
      });
    });
    return { ok: true };
  }
}

@Controller('pay-components')
export class PayComponentsController {
  constructor(@Inject(Database) private readonly database: Database) {}

  @Get()
  @SignedIn()
  list() {
    return this.database.db
      .select({
        id: payComponents.id,
        name: payComponents.name,
        kind: payComponents.kind,
        calc: payComponents.calc,
        percentBp: payComponents.percentBp,
        appliesTo: payComponents.appliesTo,
        isStatutory: payComponents.isStatutory,
        isActive: payComponents.isActive,
      })
      .from(payComponents)
      .orderBy(asc(payComponents.id));
  }

  @Post()
  @Can('staff.manage')
  async create(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(payComponentRequest, body);
    const id = newId();
    await this.database.db.transaction(async (tx) => {
      await this.checkPayParts(tx, input.appliesTo);
      await tx.insert(payComponents).values({
        id,
        ...input,
        bandTableId: input.calc === 'band_table' ? await payeTable(tx, actor) : null,
        createdBy: actor.userId,
        deviceId: actor.deviceId,
      });
      await writeAudit(tx, actor, {
        action: 'create',
        entityType: 'pay_components',
        entityId: id,
        after: input,
      });
    });
    return { id };
  }

  @Put(':id')
  @Can('staff.manage')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentActor() actor: Actor,
  ) {
    const input = validate(payComponentRequest, body);
    await this.database.db.transaction(async (tx) => {
      const [before] = await tx
        .select()
        .from(payComponents)
        .where(eq(payComponents.id, id))
        .for('update');
      if (before === undefined) throw new NotFoundException('No such pay item.');
      if (before.kind !== input.kind || before.calc !== input.calc) {
        // Stored payslips name this item: what it is cannot change, only its details.
        throw new ConflictException('A pay item keeps its type. Add a new one instead.');
      }
      await this.checkPayParts(tx, input.appliesTo);
      await tx
        .update(payComponents)
        .set({ ...input, updatedAt: new Date(), version: sql`${payComponents.version} + 1` })
        .where(eq(payComponents.id, id));
      await writeAudit(tx, actor, {
        action: 'update_setup',
        entityType: 'pay_components',
        entityId: id,
        before: {
          name: before.name,
          percentBp: before.percentBp,
          appliesTo: before.appliesTo,
          isActive: before.isActive,
        },
        after: input,
      });
    });
    return { id };
  }

  private async checkPayParts(tx: Tx, ids: readonly string[]) {
    if (ids.length === 0) return;
    const found = await tx
      .select({ id: payComponents.id })
      .from(payComponents)
      .where(and(inArray(payComponents.id, [...ids]), eq(payComponents.kind, 'earning')));
    if (found.length !== new Set(ids).size) {
      throw new BadRequestException('Choose pay parts from the list.');
    }
  }
}

/** The one PAYE table the band-table items point to; made empty the first time (rules §11). */
async function payeTable(tx: Tx, actor: Actor): Promise<string> {
  const [existing] = await tx
    .select({ id: taxBandTables.id })
    .from(taxBandTables)
    .where(eq(taxBandTables.name, PAYE_TABLE))
    .orderBy(asc(taxBandTables.effectiveFrom))
    .limit(1);
  if (existing !== undefined) return existing.id;
  const id = newId();
  await tx.insert(taxBandTables).values({
    id,
    name: PAYE_TABLE,
    effectiveFrom: '2026-01-01',
    bands: [],
    reliefs: [],
    createdBy: actor.userId,
    deviceId: actor.deviceId,
  });
  return id;
}

/**
 * A person's yearly rent from a month (rules §11 rent relief), saved with their pay. A row is
 * added only when it changes what is in force that month, so each save does not pile up rows.
 */
async function setRent(
  tx: Tx,
  actor: Actor,
  staffId: string,
  month: string,
  yearlyRentKobo: bigint,
): Promise<void> {
  const rows = await tx
    .select()
    .from(staffRents)
    .where(eq(staffRents.staffId, staffId))
    .orderBy(asc(staffRents.createdAt), asc(staffRents.id));
  const inForce = rentInForce(
    rows.map((row) => ({
      yearlyRentKobo: row.yearlyRentKobo,
      effectiveFromMonth: row.effectiveFromMonth.slice(0, 7),
    })),
    month.slice(0, 7),
  );
  if (inForce === yearlyRentKobo) return;
  await tx.insert(staffRents).values({
    id: newId(),
    staffId,
    yearlyRentKobo,
    effectiveFromMonth: month,
    createdBy: actor.userId,
    deviceId: actor.deviceId,
  });
}

/** docs/02 stores bands and reliefs with kobo as text, never a JSON number. */
function tableJson(input: TaxTableRequest) {
  return {
    bands: input.bands.map((band) => ({ up_to_kobo: band.upToKobo, rate_bp: band.rateBp })),
    reliefs: input.reliefs.map((relief) => {
      switch (relief.kind) {
        case 'fixed_yearly':
          return { kind: relief.kind, amount_kobo: relief.amountKobo };
        case 'percent_of_yearly_gross':
        case 'rent_paid':
          return { kind: relief.kind, rate_bp: relief.rateBp, cap_kobo: relief.capKobo };
        case 'deduction':
          return { kind: relief.kind, component_id: relief.componentId };
      }
    }),
  };
}

@Controller('tax-tables')
export class TaxTablesController {
  constructor(@Inject(Database) private readonly database: Database) {}

  @Get()
  @SignedIn()
  list() {
    return this.database.db
      .select({
        id: taxBandTables.id,
        effectiveFrom: taxBandTables.effectiveFrom,
        bands: taxBandTables.bands,
        reliefs: taxBandTables.reliefs,
      })
      .from(taxBandTables)
      .where(eq(taxBandTables.name, PAYE_TABLE))
      .orderBy(asc(taxBandTables.effectiveFrom));
  }

  /** A new version from a date: earlier payslips keep the bands they were worked on. */
  @Post()
  @Can('staff.manage')
  async create(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(taxTableRequest, body);
    const id = newId();
    await this.database.db.transaction(async (tx) => {
      await this.checkReliefs(tx, input);
      const [same] = await tx
        .select({ id: taxBandTables.id })
        .from(taxBandTables)
        .where(
          and(
            eq(taxBandTables.name, PAYE_TABLE),
            eq(taxBandTables.effectiveFrom, input.effectiveFrom),
          ),
        );
      if (same !== undefined) {
        throw new ConflictException('Bands from this date already exist. Change those instead.');
      }
      await tx.insert(taxBandTables).values({
        id,
        name: PAYE_TABLE,
        effectiveFrom: input.effectiveFrom,
        ...tableJson(input),
        createdBy: actor.userId,
        deviceId: actor.deviceId,
      });
      await writeAudit(tx, actor, {
        action: 'create',
        entityType: 'tax_band_tables',
        entityId: id,
        after: input,
      });
    });
    return { id };
  }

  @Put(':id')
  @Can('staff.manage')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentActor() actor: Actor,
  ) {
    const input = validate(taxTableRequest, body);
    await this.database.db.transaction(async (tx) => {
      const [before] = await tx
        .select()
        .from(taxBandTables)
        .where(eq(taxBandTables.id, id))
        .for('update');
      if (before === undefined) throw new NotFoundException('No such tax table.');
      await this.checkReliefs(tx, input);
      await tx
        .update(taxBandTables)
        .set({
          effectiveFrom: input.effectiveFrom,
          ...tableJson(input),
          updatedAt: new Date(),
          version: sql`${taxBandTables.version} + 1`,
        })
        .where(eq(taxBandTables.id, id));
      await writeAudit(tx, actor, {
        action: 'update_setup',
        entityType: 'tax_band_tables',
        entityId: id,
        before: {
          effectiveFrom: before.effectiveFrom,
          bands: before.bands,
          reliefs: before.reliefs,
        },
        after: input,
      });
    });
    return { id };
  }

  private async checkReliefs(tx: Tx, input: TaxTableRequest) {
    if (input.reliefs.filter((relief) => relief.kind === 'rent_paid').length > 1) {
      throw new BadRequestException('Enter the rent relief once.');
    }
    const ids = input.reliefs.flatMap((relief) =>
      relief.kind === 'deduction' ? [relief.componentId] : [],
    );
    if (ids.length === 0) return;
    const found = await tx
      .select({ id: payComponents.id })
      .from(payComponents)
      .where(and(inArray(payComponents.id, ids), eq(payComponents.kind, 'deduction')));
    if (found.length !== new Set(ids).size) {
      throw new BadRequestException('A relief must be one of the deductions.');
    }
  }
}

@Controller('payroll')
export class PayrollController {
  constructor(
    @Inject(Database) private readonly database: Database,
    @Inject(SecretBox) private readonly box: SecretBox,
  ) {}

  @Get('bank-layout')
  @SignedIn()
  async layout() {
    const [row] = await this.database.db
      .select({ layout: schoolSettings.bankScheduleLayout })
      .from(schoolSettings)
      .limit(1);
    return { columns: row?.layout ?? DEFAULT_BANK_SCHEDULE_LAYOUT };
  }

  @Put('bank-layout')
  @Can('staff.manage')
  async setLayout(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(bankScheduleLayoutRequest, body);
    await this.database.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ id: schoolSettings.id, layout: schoolSettings.bankScheduleLayout })
        .from(schoolSettings)
        .for('update');
      if (row === undefined)
        throw new ConflictException('School settings have not been set up yet.');
      await tx
        .update(schoolSettings)
        .set({ bankScheduleLayout: input.columns, updatedAt: new Date() })
        .where(eq(schoolSettings.id, row.id));
      await writeAudit(tx, actor, {
        action: 'update_setup',
        entityType: 'school_settings',
        entityId: row.id,
        before: { bankScheduleLayout: row.layout },
        after: { bankScheduleLayout: input.columns },
      });
    });
    return input;
  }

  /**
   * The bank payment file for an approved or paid month (docs/03: Admin and Proprietor).
   * It needs the account numbers, so it is opened online and logged as an export; the
   * values themselves are never logged (rule 14). The browser makes the CSV or Excel file.
   */
  @Get(':id/bank-schedule')
  @Can('payroll.export_bank_schedule')
  async bankSchedule(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    const [run] = await this.database.db.select().from(payrollRuns).where(eq(payrollRuns.id, id));
    if (run === undefined) throw new NotFoundException('No such payroll.');
    if (run.status !== 'approved' && run.status !== 'paid') {
      throw new ConflictException(
        'The bank file is ready once the Proprietor approves the payroll.',
      );
    }
    const rows = await this.database.db
      .select({
        staffNo: staff.staffNo,
        staffName: staff.fullName,
        accountName: staff.bankAccountName,
        bankName: staff.bankName,
        accountNumber: staff.bankAccountNumber,
        netKobo: payslips.netKobo,
      })
      .from(payslips)
      .innerJoin(staff, eq(staff.id, payslips.staffId))
      .where(and(eq(payslips.payrollRunId, id), sql`${payslips.netKobo} > 0`))
      .orderBy(asc(staff.staffNo));
    const totalKobo = sumKobo(rows.map((row) => row.netKobo));
    // Logged before anything is opened, so an export can never go unrecorded.
    await writeAudit(this.database.db, actor, {
      action: 'export',
      entityType: 'payroll_runs',
      entityId: id,
      after: { report: 'bank_schedule', rowCount: rows.length, totalKobo: totalKobo.toString() },
    });
    const { columns } = await this.layout();
    return {
      month: run.month,
      columns,
      rows: rows.map((row) => ({
        staffNo: row.staffNo,
        staffName: row.staffName,
        accountName: row.accountName,
        bankName: row.bankName,
        accountNumber: row.accountNumber === null ? null : this.box.open(row.accountNumber),
        amountKobo: row.netKobo.toString(),
      })),
    };
  }
}
