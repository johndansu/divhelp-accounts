-- Miscellaneous (John, 10 Dec 2026): a fee item, an expense category and an income category,
-- there from the start. The ids match packages/shared/src/miscellaneous.ts. The fee goes only on
-- the bills of students signed up for it (an optional item, paid after the fees, rules §6), and
-- is left out of discounts until an Admin says otherwise in Setup, Fee items.
INSERT INTO "fee_items" ("id", "name", "kind", "priority", "discountable") VALUES
  ('01a261ad-9c7d-74a8-a997-7e5f79deba45', 'Miscellaneous', 'optional', 5, false)
  ON CONFLICT ("id") DO NOTHING;
--> statement-breakpoint
INSERT INTO "expense_categories" ("id", "name") VALUES
  ('01a261ad-9c86-70e5-a2c1-0fab383edbe1', 'Miscellaneous')
  ON CONFLICT ("id") DO NOTHING;
--> statement-breakpoint
INSERT INTO "income_categories" ("id", "name") VALUES
  ('01a261ad-9c86-70e5-a2c1-109bbe718cf6', 'Miscellaneous')
  ON CONFLICT ("id") DO NOTHING;
