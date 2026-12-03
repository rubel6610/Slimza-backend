-- Earnings by currency: the currency the customer was viewing (payment stays GBP) and its rate.
ALTER TABLE `Order` ADD COLUMN `displayCurrency` VARCHAR(3) NOT NULL DEFAULT 'GBP',
    ADD COLUMN `displayRate` DOUBLE NOT NULL DEFAULT 1;
CREATE INDEX `Order_paymentStatus_createdAt_idx` ON `Order`(`paymentStatus`, `createdAt`);
