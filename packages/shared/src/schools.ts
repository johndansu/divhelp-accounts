/**
 * The two schools the accounts office serves (John, 7 Dec 2026). Every class belongs to one,
 * and a student's bill, receipt and breakdown print under that school's crest, name, motto
 * and addresses (each school has several sites), with its own phone and email.
 * Migration 0009 writes these two rows with these ids; the sign-in screen shows them before
 * anyone has signed in, so it reads them from here.
 */
export const SCHOOLS = [
  {
    id: '01a24fce-74bf-7100-9820-d6caf0e7b9d3',
    name: 'Div-Help Schools',
    motto: 'God Our Helper.',
    /** The classes it takes, as schoolForClassName below sorts them (John, 9 Dec 2026). */
    classes: 'Toddler 1 to Grade 5',
    logoKey: 'div-help-schools',
    admissionPrefix: 'DHS',
    phone: '0701 631 1728',
    email: 'divhelpschools@gmail.com',
    addresses: [
      '16 Orobiyi Street, off Arowojobe Street, Oshodi, Lagos',
      '10 Adeyinka Allen Street, Mafoluku, Oshodi, Lagos',
      '5 Edun Street (Annex 2), off Arowojobe Street, Oshodi, Lagos',
      '33 Arowojobe Street (opposite Adidde Supermarket), Oshodi, Lagos',
    ],
  },
  {
    id: '01a24fce-74c1-71e8-bafb-a8bd701c3f06',
    name: 'Div-Help College',
    motto: 'Leadership per Excellence',
    classes: 'Year 7 to Year 12',
    logoKey: 'div-help-college',
    admissionPrefix: 'DHC',
    phone: '0907 279 7985',
    email: 'divhelpcollege@gmail.com',
    addresses: [
      '9 Orobiyi Street, off Arowojobe Street, Mafoluku/Oshodi, Lagos',
      '21 Orona Street, off Owoseni Street, Oshodi, Lagos',
    ],
  },
] as const;

export const [PRIMARY_SCHOOL, COLLEGE] = SCHOOLS;

/**
 * Year 7 to Year 12 are the College; Toddler 1 to Grade 5 are Div-Help Schools (John, 9 Dec
 * 2026). JSS and SS, the sample data's older names, are the College too.
 */
export function schoolForClassName(className: string): (typeof SCHOOLS)[number] {
  return /^((JSS|SS)\s*\d|Year\s*(7|8|9|1[0-2])\b)/i.test(className.trim())
    ? COLLEGE
    : PRIMARY_SCHOOL;
}

/** The school's admission number prefix (John, 7 Dec 2026); null for a school the app does not know. */
export function admissionPrefixOf(schoolId: string): string | null {
  return SCHOOLS.find((school) => school.id === schoolId)?.admissionPrefix ?? null;
}

/** Where the web app serves a school's crest: PNG with the background removed. */
export const logoPath = (logoKey: string): string => `/logos/${logoKey}.png`;
