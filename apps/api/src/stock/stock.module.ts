import { Module } from '@nestjs/common';
import { AssetCategoriesController, StockItemsController } from './setup.controller.js';

/** Stock items and asset categories (docs/04 A8 and A11, rules §13 and §14). */
@Module({
  controllers: [StockItemsController, AssetCategoriesController],
})
export class StockModule {}
