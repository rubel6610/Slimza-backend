import { Controller, Get, NotFoundException, Param, Res } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Readable } from 'node:stream';
import { Public } from '../auth/decorators/public.decorator.js';
import { StorageService } from './storage.service.js';

/** Keys look like "products/1795645369650-img-3676.png" or "uploads/<uuid>.jpg". */
const SAFE_KEY = /^[A-Za-z0-9][A-Za-z0-9._\-/ ]{0,300}$/;

/**
 * GET /Api/files/<key> — uploaded files (product images, CMS images, avatars) from the bucket.
 * The bucket (MinIO) stays private; going through the API means images work from phones and any
 * domain the API is reachable on. Keys are unique, so browsers cache them for a year.
 */
@Public()
@SkipThrottle()
@Controller('files')
export class FilesController {
  constructor(private readonly storage: StorageService) {}

  @Get('*key')
  async serve(@Param('key') rawKey: string | string[], @Res() res: Response) {
    const key = (Array.isArray(rawKey) ? rawKey.join('/') : rawKey).replace(/^\/+/, '');
    if (!SAFE_KEY.test(key) || key.split('/').some((part) => part === '..' || part === '.')) throw new NotFoundException('File not found');
    const file = await this.storage.getObject(key);
    if (!file?.Body) throw new NotFoundException('File not found');

    res.setHeader('Content-Type', file.ContentType ?? 'application/octet-stream');
    if (file.ContentLength !== undefined) res.setHeader('Content-Length', String(file.ContentLength));
    if (file.ETag) res.setHeader('ETag', file.ETag);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Images can be shown on the storefront's own domain.
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    (file.Body as Readable).pipe(res);
  }
}
