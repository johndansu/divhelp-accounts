ALTER TYPE "public"."cash_source" ADD VALUE 'stock_purchase';--> statement-breakpoint
ALTER TYPE "public"."cash_source" ADD VALUE 'asset_disposal';--> statement-breakpoint
ALTER TYPE "public"."review_flag_kind" ADD VALUE 'negative_stock';--> statement-breakpoint
ALTER TABLE "inventory_items" DROP CONSTRAINT "inventory_items_qty";--> statement-breakpoint
ALTER TABLE "asset_categories" ADD COLUMN "tag_code" text NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "money_account_id" uuid;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_money_account_id_money_accounts_id_fk" FOREIGN KEY ("money_account_id") REFERENCES "public"."money_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_categories" ADD CONSTRAINT "asset_categories_tag_code_unique" UNIQUE("tag_code");--> statement-breakpoint
ALTER TABLE "asset_categories" ADD CONSTRAINT "asset_categories_tag_code" CHECK ("asset_categories"."tag_code" ~ '^[A-Z0-9]+(-[A-Z0-9]+)*$');