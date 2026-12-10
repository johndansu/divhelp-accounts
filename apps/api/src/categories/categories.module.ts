import { Module } from '@nestjs/common';
import { CategoriesController } from './categories.controller.js';

/** Setup, Expense and income categories (docs/04 A11). */
@Module({ controllers: [CategoriesController] })
export class CategoriesModule {}
