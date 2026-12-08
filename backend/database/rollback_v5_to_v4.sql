-- ============================================================================
-- Safe Rollback Script: Digital House Tax System v5 -> v4
-- Reverts v5 multi-jurisdiction schema additions while preserving all v4
-- properties, users, payments, receipts, grievances, inspections, and logs.
-- Recommended: Take a mysqldump backup before running any schema rollback.
-- ============================================================================

USE digital_house_tax;

-- 0. Remove v5-only sample ULB wards (preserving all v4 W01-W05 and custom wards)
DELETE FROM wards WHERE ward_code IN ('BLR-W112', 'BLR-W150', 'MUM-A', 'MUM-KW', 'CHN-121');

-- 1. Drop v5 Additive Columns on Existing v4 Tables (Safe via INFORMATION_SCHEMA)
SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='property_assessments' AND COLUMN_NAME='rule_source_type')>0,
  'ALTER TABLE property_assessments DROP COLUMN rule_source_type', 'SELECT 1');
PREPARE r1 FROM @sql; EXECUTE r1; DEALLOCATE PREPARE r1;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='property_assessments' AND COLUMN_NAME='assessment_method')>0,
  'ALTER TABLE property_assessments DROP COLUMN assessment_method', 'SELECT 1');
PREPARE r2 FROM @sql; EXECUTE r2; DEALLOCATE PREPARE r2;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='property_assessments' AND COLUMN_NAME='rule_version_id')>0,
  'ALTER TABLE property_assessments DROP COLUMN rule_version_id', 'SELECT 1');
PREPARE r3 FROM @sql; EXECUTE r3; DEALLOCATE PREPARE r3;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='property_assessments' AND COLUMN_NAME='jurisdiction_id')>0,
  'ALTER TABLE property_assessments DROP COLUMN jurisdiction_id', 'SELECT 1');
PREPARE r4 FROM @sql; EXECUTE r4; DEALLOCATE PREPARE r4;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='properties' AND COLUMN_NAME='annual_rent_value')>0,
  'ALTER TABLE properties DROP COLUMN annual_rent_value', 'SELECT 1');
PREPARE r5 FROM @sql; EXECUTE r5; DEALLOCATE PREPARE r5;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='properties' AND COLUMN_NAME='guidance_value_per_sqft')>0,
  'ALTER TABLE properties DROP COLUMN guidance_value_per_sqft', 'SELECT 1');
PREPARE r6 FROM @sql; EXECUTE r6; DEALLOCATE PREPARE r6;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='properties' AND COLUMN_NAME='parking_sqft')>0,
  'ALTER TABLE properties DROP COLUMN parking_sqft', 'SELECT 1');
PREPARE r7 FROM @sql; EXECUTE r7; DEALLOCATE PREPARE r7;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='properties' AND COLUMN_NAME='construction_year')>0,
  'ALTER TABLE properties DROP COLUMN construction_year', 'SELECT 1');
PREPARE r8 FROM @sql; EXECUTE r8; DEALLOCATE PREPARE r8;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='properties' AND COLUMN_NAME='rule_version_id')>0,
  'ALTER TABLE properties DROP COLUMN rule_version_id', 'SELECT 1');
PREPARE r9 FROM @sql; EXECUTE r9; DEALLOCATE PREPARE r9;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='properties' AND COLUMN_NAME='jurisdiction_id')>0,
  'ALTER TABLE properties DROP COLUMN jurisdiction_id', 'SELECT 1');
PREPARE r10 FROM @sql; EXECUTE r10; DEALLOCATE PREPARE r10;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='wards' AND COLUMN_NAME='zone_id')>0,
  'ALTER TABLE wards DROP COLUMN zone_id', 'SELECT 1');
PREPARE r11 FROM @sql; EXECUTE r11; DEALLOCATE PREPARE r11;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='wards' AND COLUMN_NAME='jurisdiction_id')>0,
  'ALTER TABLE wards DROP COLUMN jurisdiction_id', 'SELECT 1');
PREPARE r12 FROM @sql; EXECUTE r12; DEALLOCATE PREPARE r12;

-- 2. Drop v5 New Tables in Reverse Foreign-Key Dependency Order
DROP TABLE IF EXISTS tax_rule_versions;
DROP TABLE IF EXISTS jurisdiction_zones;
DROP TABLE IF EXISTS jurisdictions;
