import { Module } from '@nestjs/common';
import { ClassSetupController } from './classes.controller.js';

/** Setup, Classes (docs/04 A11): classes, promotion order, moving students between classes. */
@Module({ controllers: [ClassSetupController] })
export class ClassesModule {}
