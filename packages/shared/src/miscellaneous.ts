/**
 * Miscellaneous (John, 10 Dec 2026): a fee item for the students who owe it, an expense
 * category and an income category, there from the start. Migration 0014 writes these three
 * rows with these ids, so the Miscellaneous report finds them even after an Admin renames one.
 */
export const MISCELLANEOUS = {
  name: 'Miscellaneous',
  /** An optional fee item: on the bills of the students signed up for it, priced per class. */
  feeItemId: '01a261ad-9c7d-74a8-a997-7e5f79deba45',
  expenseCategoryId: '01a261ad-9c86-70e5-a2c1-0fab383edbe1',
  incomeCategoryId: '01a261ad-9c86-70e5-a2c1-109bbe718cf6',
} as const;
