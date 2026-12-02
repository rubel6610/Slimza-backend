-- What a coupon reduces: all | products | bundles | sachets (Discovery Packs).
ALTER TABLE `Coupon` ADD COLUMN `appliesTo` VARCHAR(20) NOT NULL DEFAULT 'all';
