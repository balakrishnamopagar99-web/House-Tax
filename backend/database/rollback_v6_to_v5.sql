-- ============================================================================
-- Safe Rollback Script: Digital House Tax System v6 -> v5
-- Reverts v6 schema additions while preserving all v1-v5 records
-- (properties, users, jurisdictions, tax_rule_versions, payments, grievances, logs).
-- Recommended: Take a mysqldump backup before running any rollback.
-- ============================================================================

USE digital_house_tax;

-- 1. Drop v6 New Tables in Safe Order
DROP TABLE IF EXISTS system_masters;
DROP TABLE IF EXISTS helpdesk_tickets;
DROP TABLE IF EXISTS payment_attempts;
DROP TABLE IF EXISTS municipal_notices;
DROP TABLE IF EXISTS public_notices;
DROP TABLE IF EXISTS mutation_requests;
DROP TABLE IF EXISTS tax_demands;

-- 2. Drop v6 Additive Columns on Existing Tables (INFORMATION_SCHEMA guarded)
SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='grievances' AND COLUMN_NAME='pre_deposit_amount')>0,
  'ALTER TABLE grievances DROP COLUMN pre_deposit_amount', 'SELECT 1');
PREPARE r1 FROM @sql; EXECUTE r1; DEALLOCATE PREPARE r1;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='property_documents' AND COLUMN_NAME='verified_at')>0,
  'ALTER TABLE property_documents DROP COLUMN verified_at', 'SELECT 1');
PREPARE r2 FROM @sql; EXECUTE r2; DEALLOCATE PREPARE r2;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='property_documents' AND COLUMN_NAME='verified_by')>0,
  'ALTER TABLE property_documents DROP COLUMN verified_by', 'SELECT 1');
PREPARE r3 FROM @sql; EXECUTE r3; DEALLOCATE PREPARE r3;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='property_documents' AND COLUMN_NAME='verification_status')>0,
  'ALTER TABLE property_documents DROP COLUMN verification_status', 'SELECT 1');
PREPARE r4 FROM @sql; EXECUTE r4; DEALLOCATE PREPARE r4;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='properties' AND COLUMN_NAME='occupancy_classification')>0,
  'ALTER TABLE properties DROP COLUMN occupancy_classification', 'SELECT 1');
PREPARE r5 FROM @sql; EXECUTE r5; DEALLOCATE PREPARE r5;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='properties' AND COLUMN_NAME='land_area_sqft')>0,
  'ALTER TABLE properties DROP COLUMN land_area_sqft', 'SELECT 1');
PREPARE r6 FROM @sql; EXECUTE r6; DEALLOCATE PREPARE r6;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='properties' AND COLUMN_NAME='district')>0,
  'ALTER TABLE properties DROP COLUMN district', 'SELECT 1');
PREPARE r7 FROM @sql; EXECUTE r7; DEALLOCATE PREPARE r7;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='properties' AND COLUMN_NAME='assessment_number')>0,
  'ALTER TABLE properties DROP COLUMN assessment_number', 'SELECT 1');
PREPARE r8 FROM @sql; EXECUTE r8; DEALLOCATE PREPARE r8;
