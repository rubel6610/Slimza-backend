-- Sachets: how many of one sachet a Discovery Pack may hold (null = no limit).
ALTER TABLE `Product` ADD COLUMN `maxPerPack` INTEGER NULL;
