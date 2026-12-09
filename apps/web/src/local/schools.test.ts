import { COLLEGE, logoPath, PRIMARY_SCHOOL } from '@divhelp/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import type { LocalDb } from './db.js';
import { contactLine, schoolDetails, studentSchools } from './receipts.js';
import { insertRow } from './schema.js';
import { memoryDb } from './test-support.js';

// Each student's papers carry their class's school (John, 7 Dec 2026).

let db: LocalDb;
const id = (n: number) => `0190a000-0000-7000-8000-${String(n).padStart(12, '0')}`;

beforeEach(async () => {
  db = await memoryDb();
  await db.batch([
    insertRow('school_settings', {
      id: id(1),
      school_name: 'Divhelp',
      address: 'The office address',
      phone: '0803 000 0000',
      bill_footer_text: 'School resumes on 7 Sep 2026.',
    }),
    ...[PRIMARY_SCHOOL, COLLEGE].map((school) =>
      insertRow('schools', {
        id: school.id,
        name: school.name,
        motto: school.motto,
        logo_key: school.logoKey,
        addresses: JSON.stringify(school.addresses),
        phone: school.phone,
        email: school.email,
        // Each school's own account on its bills (docs/10, John 8 Dec 2026). One half-filled
        // entry is left off rather than printed without a number.
        bank_details: JSON.stringify(
          school.id === COLLEGE.id
            ? [
                {
                  bank: 'Access Bank',
                  accountName: 'Div-Help College',
                  accountNumber: '0123456789',
                },
                { bank: 'Zenith Bank', accountName: 'Div-Help College', accountNumber: '' },
              ]
            : [],
        ),
        is_active: 1,
      }),
    ),
    insertRow('classes', { id: id(10), name: 'Grade 3', school_id: PRIMARY_SCHOOL.id }),
    insertRow('classes', { id: id(11), name: 'SS 2', school_id: COLLEGE.id }),
    insertRow('classes', { id: id(12), name: 'Class with no school yet' }),
    insertRow('students', { id: id(20), class_id: id(10) }),
    insertRow('students', { id: id(21), class_id: id(11) }),
    insertRow('students', { id: id(22), class_id: id(12) }),
  ]);
});

describe("a student's letterhead", () => {
  it("is their class's school: crest, name, motto, every site, its phone and email", async () => {
    const schools = await studentSchools(db, [id(20), id(21)]);
    expect(schools.get(id(20))).toEqual({
      name: 'Div-Help Schools',
      motto: 'God Our Helper.',
      addresses: [...PRIMARY_SCHOOL.addresses],
      phone: '0701 631 1728',
      email: 'divhelpschools@gmail.com',
      logoUrl: logoPath('div-help-schools'),
      banks: [],
      billFooter: 'School resumes on 7 Sep 2026.',
    });
    expect(schools.get(id(21))).toMatchObject({
      name: 'Div-Help College',
      motto: 'Leadership per Excellence',
      addresses: [...COLLEGE.addresses],
      phone: '0907 279 7985',
      email: 'divhelpcollege@gmail.com',
      logoUrl: '/logos/div-help-college.png',
      banks: [
        { bank: 'Access Bank', accountName: 'Div-Help College', accountNumber: '0123456789' },
      ],
    });
    expect(contactLine(schools.get(id(21))!)).toBe('0907 279 7985 · divhelpcollege@gmail.com');
  });

  it("falls back to the office's letterhead when the class has no school", async () => {
    const schools = await studentSchools(db, [id(22)]);
    expect(schools.get(id(22))).toEqual(await schoolDetails(db));
    expect(schools.get(id(22))).toMatchObject({ logoUrl: null, addresses: ['The office address'] });
  });
});
