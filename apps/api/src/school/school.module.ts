import { Module } from '@nestjs/common';
import { SchoolController } from './school.controller.js';

/** Setup, School details and letterhead (docs/04 A11). */
@Module({ controllers: [SchoolController] })
export class SchoolModule {}
