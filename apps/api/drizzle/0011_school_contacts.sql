ALTER TABLE "schools" ADD COLUMN "phone" text;--> statement-breakpoint
ALTER TABLE "schools" ADD COLUMN "email" text;--> statement-breakpoint
-- Each school's own phone and email, printed on its papers (John, 7 Dec 2026). The same values
-- are in packages/shared schools.ts.
UPDATE "schools" SET "phone" = '0701 631 1728', "email" = 'divhelpschools@gmail.com'
  WHERE "id" = '01a24fce-74bf-7100-9820-d6caf0e7b9d3';
--> statement-breakpoint
UPDATE "schools" SET "phone" = '0907 279 7985', "email" = 'divhelpcollege@gmail.com'
  WHERE "id" = '01a24fce-74c1-71e8-bafb-a8bd701c3f06';
