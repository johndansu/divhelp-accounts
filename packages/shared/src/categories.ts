import { z } from 'zod';

// Setup, Expense and income categories (docs/04 A11, John, 10 Dec 2026): an Admin adds,
// renames and takes categories out of use, online. Categories for assets are made by Asset
// categories and are not changed here.

export const CATEGORY_LISTS = ['expense', 'income'] as const;
export type CategoryList = (typeof CATEGORY_LISTS)[number];

export const categoryRequest = z.object({
  name: z
    .string({ message: 'Enter the category name, like Generator fuel.' })
    .trim()
    .min(1, 'Enter the category name, like Generator fuel.')
    .max(60, 'Keep the name under 60 characters.'),
  isActive: z.boolean(),
});

export type CategoryRequest = z.infer<typeof categoryRequest>;
