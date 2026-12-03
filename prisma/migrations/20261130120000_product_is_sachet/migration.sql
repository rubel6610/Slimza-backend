-- Discovery Pack sachets: products sold one by one from the homepage section, never listed with products.
ALTER TABLE `Product` ADD COLUMN `isSachet` BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX `Product_isSachet_idx` ON `Product`(`isSachet`);
