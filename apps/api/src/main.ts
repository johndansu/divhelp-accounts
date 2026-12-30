import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { allowLargeUploads } from './http/body-limit.js';
import { addSecurityHeaders } from './http/security-headers.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  addSecurityHeaders(app);
  allowLargeUploads(app);
  app.enableShutdownHooks();
  const port = process.env.API_PORT ?? '3000';
  await app.listen(port);
}

void bootstrap();
