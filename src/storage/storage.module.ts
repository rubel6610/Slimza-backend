import { Global, Module } from '@nestjs/common';
import { StorageService } from './storage.service.js';
import { StorageController } from './storage.controller.js';
import { FilesController } from './files.controller.js';
import { ConfigModule } from '@nestjs/config';

@Global()
@Module({
  controllers: [StorageController, FilesController],
  providers: [StorageService],
  imports: [ConfigModule],
  exports: [StorageService],
})
export class StorageModule {}
