import { StandardSchemaValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { AppModule, ObserveInstrument } from './app.module.js';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    instrument: ObserveInstrument,
  });

  app.set('trust proxy',1)
  app.set('etag', false);
  app.use(cookieParser());
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  app.setGlobalPrefix('Api', {
    exclude: ['/', 'health', 'uploads/:folder/:filename'],
  });

  // Ensure auth and CMS endpoints are never cached by browsers, proxies, or Cloudflare
  app.use(['/Api/auth', '/Api/cms'], (_req: unknown, res: any, next: () => void) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    next();
  });
// CORS_ORIGIN: comma-separated, e.g. "https://slimza.com,https://www.slimza.com"
const allowedOrigins = (process.env.CORS_ORIGIN || 'http://localhost:3000')
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);


app.enableCors({
  origin: allowedOrigins,
  methods: 'GET,HEAD,PUT,PATCH,POST,DELETE',
  credentials: true,
  allowedHeaders: 'Content-Type, Accept, Authorization',
});


  await app.listen(process.env.PORT ?? 5173, '0.0.0.0', () => {
    console.log(`Server is running on port ${process.env.PORT ?? 5173}`);
  });
}
await bootstrap();
