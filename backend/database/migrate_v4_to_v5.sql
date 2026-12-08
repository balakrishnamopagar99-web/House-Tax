-- ============================================================================
-- Non-Destructive Migration Script: Digital House Tax System v4 -> v5
-- Pan-India Multi-Jurisdiction & Multi-Methodology Property Tax Architecture
-- Compatible with MySQL 5.7+, MySQL 8.0+, and MariaDB (XAMPP phpMyAdmin)
-- Safe to run on an existing v4 database without deleting any existing records.
-- ============================================================================

USE digital_house_tax;

-- 1. Jurisdictions (States, Cities, Municipal Corporations / ULBs)
CREATE TABLE IF NOT EXISTS jurisdictions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  jurisdiction_code VARCHAR(32) NOT NULL UNIQUE,
  state_name VARCHAR(80) NOT NULL,
  city_name VARCHAR(80) NOT NULL,
  ulb_name VARCHAR(160) NOT NULL,
  ulb_type ENUM('Municipal Corporation', 'Municipal Council', 'Town Panchayat', 'City Corporation', 'Demonstration ULB') NOT NULL DEFAULT 'Municipal Corporation',
  governing_act VARCHAR(180) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- 2. Jurisdiction Zone / Value Tiers (e.g. Value Zones A-F, Circle Tiers, Standard Zones)
CREATE TABLE IF NOT EXISTS jurisdiction_zones (
  id INT AUTO_INCREMENT PRIMARY KEY,
  jurisdiction_id INT NOT NULL,
  zone_code VARCHAR(32) NOT NULL,
  zone_name VARCHAR(80) NOT NULL,
  zone_multiplier DECIMAL(6,3) NOT NULL DEFAULT 1.000,
  default_unit_rate DECIMAL(10,2) DEFAULT NULL,
  guidance_value_per_sqft DECIMAL(12,2) DEFAULT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  UNIQUE KEY uq_jzone (jurisdiction_id, zone_code),
  CONSTRAINT fk_jzone_jurisdiction FOREIGN KEY (jurisdiction_id) REFERENCES jurisdictions(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 3. Versioned Municipal Tax Rules (Supports UAV, CV, ARV, CUSTOM per Jurisdiction)
CREATE TABLE IF NOT EXISTS tax_rule_versions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  jurisdiction_id INT NOT NULL,
  version_code VARCHAR(40) NOT NULL,
  assessment_method ENUM('UAV', 'CV', 'ARV', 'CUSTOM') NOT NULL DEFAULT 'UAV',
  rule_source_type ENUM('OFFICIAL_VERIFIED_REF', 'DEMO_PRESET') NOT NULL DEFAULT 'DEMO_PRESET',
  source_citation VARCHAR(255) NOT NULL,
  assessment_year VARCHAR(20) NOT NULL DEFAULT '2026-27',
  effective_from DATE NOT NULL,
  effective_to DATE DEFAULT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  rules_config_json LONGTEXT NOT NULL,
  created_by INT DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_jver (jurisdiction_id, version_code, assessment_year),
  CONSTRAINT fk_trv_jurisdiction FOREIGN KEY (jurisdiction_id) REFERENCES jurisdictions(id) ON DELETE CASCADE,
  CONSTRAINT fk_trv_user FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- 4. Additive Columns on Existing Tables (Safe if re-run)
SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='wards' AND COLUMN_NAME='jurisdiction_id')=0,
  'ALTER TABLE wards ADD COLUMN jurisdiction_id INT DEFAULT NULL AFTER id', 'SELECT 1');
PREPARE s1 FROM @sql; EXECUTE s1; DEALLOCATE PREPARE s1;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='wards' AND COLUMN_NAME='zone_id')=0,
  'ALTER TABLE wards ADD COLUMN zone_id INT DEFAULT NULL AFTER jurisdiction_id', 'SELECT 1');
PREPARE s2 FROM @sql; EXECUTE s2; DEALLOCATE PREPARE s2;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='properties' AND COLUMN_NAME='jurisdiction_id')=0,
  'ALTER TABLE properties ADD COLUMN jurisdiction_id INT DEFAULT NULL AFTER property_code', 'SELECT 1');
PREPARE s3 FROM @sql; EXECUTE s3; DEALLOCATE PREPARE s3;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='properties' AND COLUMN_NAME='rule_version_id')=0,
  'ALTER TABLE properties ADD COLUMN rule_version_id INT DEFAULT NULL AFTER jurisdiction_id', 'SELECT 1');
PREPARE s4 FROM @sql; EXECUTE s4; DEALLOCATE PREPARE s4;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='properties' AND COLUMN_NAME='construction_year')=0,
  'ALTER TABLE properties ADD COLUMN construction_year SMALLINT DEFAULT NULL AFTER floors', 'SELECT 1');
PREPARE s5 FROM @sql; EXECUTE s5; DEALLOCATE PREPARE s5;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='properties' AND COLUMN_NAME='parking_sqft')=0,
  'ALTER TABLE properties ADD COLUMN parking_sqft INT NOT NULL DEFAULT 0 AFTER area_sqft', 'SELECT 1');
PREPARE s6 FROM @sql; EXECUTE s6; DEALLOCATE PREPARE s6;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='properties' AND COLUMN_NAME='guidance_value_per_sqft')=0,
  'ALTER TABLE properties ADD COLUMN guidance_value_per_sqft DECIMAL(12,2) DEFAULT NULL AFTER parking_sqft', 'SELECT 1');
PREPARE s7 FROM @sql; EXECUTE s7; DEALLOCATE PREPARE s7;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='properties' AND COLUMN_NAME='annual_rent_value')=0,
  'ALTER TABLE properties ADD COLUMN annual_rent_value DECIMAL(12,2) DEFAULT NULL AFTER guidance_value_per_sqft', 'SELECT 1');
PREPARE s8 FROM @sql; EXECUTE s8; DEALLOCATE PREPARE s8;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='property_assessments' AND COLUMN_NAME='jurisdiction_id')=0,
  'ALTER TABLE property_assessments ADD COLUMN jurisdiction_id INT DEFAULT NULL AFTER property_id', 'SELECT 1');
PREPARE s9 FROM @sql; EXECUTE s9; DEALLOCATE PREPARE s9;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='property_assessments' AND COLUMN_NAME='rule_version_id')=0,
  'ALTER TABLE property_assessments ADD COLUMN rule_version_id INT DEFAULT NULL AFTER jurisdiction_id', 'SELECT 1');
PREPARE s10 FROM @sql; EXECUTE s10; DEALLOCATE PREPARE s10;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='property_assessments' AND COLUMN_NAME='assessment_method')=0,
  'ALTER TABLE property_assessments ADD COLUMN assessment_method VARCHAR(20) DEFAULT NULL AFTER rule_version_id', 'SELECT 1');
PREPARE s11 FROM @sql; EXECUTE s11; DEALLOCATE PREPARE s11;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='property_assessments' AND COLUMN_NAME='rule_source_type')=0,
  'ALTER TABLE property_assessments ADD COLUMN rule_source_type VARCHAR(30) DEFAULT NULL AFTER assessment_method', 'SELECT 1');
PREPARE s12 FROM @sql; EXECUTE s12; DEALLOCATE PREPARE s12;

-- 5. Seed Jurisdictions (Preserving existing Demo ULB as #1, plus Bengaluru BBMP, Mumbai BMC Template, Chennai GCC Template)
INSERT INTO jurisdictions (jurisdiction_code, state_name, city_name, ulb_name, ulb_type, governing_act)
VALUES
  ('ULB-GEN-DEMO', 'Pan-India (Demo)', 'Sample City', 'Generic Municipal Corporation (Demo Preset)', 'Demonstration ULB', 'Configurable ULB Demonstration Preset — Not Statutory'),
  ('KA-BLR-BBMP', 'Karnataka', 'Bengaluru', 'Bruhat Bengaluru Mahanagara Palike (BBMP)', 'Municipal Corporation', 'BBMP Act, 2020 (Section 144 & 2024 Rules)'),
  ('MH-MUM-BMC', 'Maharashtra', 'Mumbai', 'Brihanmumbai Municipal Corporation (Sample Template)', 'Municipal Corporation', 'Mumbai Municipal Corporation Act, 1888 (Capital Value Methodology)'),
  ('TN-CHN-GCC', 'Tamil Nadu', 'Chennai', 'Greater Chennai Corporation (Sample Template)', 'Municipal Corporation', 'Chennai City Municipal Corporation Act, 1919 / TN ULB Act (ARV)')
ON DUPLICATE KEY UPDATE ulb_name = VALUES(ulb_name);

-- 6. Seed Jurisdiction Zones
INSERT INTO jurisdiction_zones (jurisdiction_id, zone_code, zone_name, zone_multiplier, default_unit_rate, guidance_value_per_sqft)
SELECT id, 'CEN', 'Central Zone', 1.000, NULL, NULL FROM jurisdictions WHERE jurisdiction_code = 'ULB-GEN-DEMO'
ON DUPLICATE KEY UPDATE zone_name = VALUES(zone_name);

INSERT INTO jurisdiction_zones (jurisdiction_id, zone_code, zone_name, zone_multiplier, default_unit_rate, guidance_value_per_sqft)
SELECT id, 'NTH', 'North Zone', 1.000, NULL, NULL FROM jurisdictions WHERE jurisdiction_code = 'ULB-GEN-DEMO'
ON DUPLICATE KEY UPDATE zone_name = VALUES(zone_name);

INSERT INTO jurisdiction_zones (jurisdiction_id, zone_code, zone_name, zone_multiplier, default_unit_rate, guidance_value_per_sqft)
SELECT id, 'STH', 'South Zone', 1.000, NULL, NULL FROM jurisdictions WHERE jurisdiction_code = 'ULB-GEN-DEMO'
ON DUPLICATE KEY UPDATE zone_name = VALUES(zone_name);

INSERT INTO jurisdiction_zones (jurisdiction_id, zone_code, zone_name, zone_multiplier, default_unit_rate, guidance_value_per_sqft)
SELECT id, 'EST', 'East Zone', 1.000, NULL, NULL FROM jurisdictions WHERE jurisdiction_code = 'ULB-GEN-DEMO'
ON DUPLICATE KEY UPDATE zone_name = VALUES(zone_name);

INSERT INTO jurisdiction_zones (jurisdiction_id, zone_code, zone_name, zone_multiplier, default_unit_rate, guidance_value_per_sqft)
SELECT id, 'WST', 'West Zone', 1.000, NULL, NULL FROM jurisdictions WHERE jurisdiction_code = 'ULB-GEN-DEMO'
ON DUPLICATE KEY UPDATE zone_name = VALUES(zone_name);

-- Bengaluru BBMP Value Zones A-F (SAS Residential UAV reference base rates per sq.ft/month)
INSERT INTO jurisdiction_zones (jurisdiction_id, zone_code, zone_name, zone_multiplier, default_unit_rate, guidance_value_per_sqft)
SELECT id, 'ZONE-A', 'Zone A (Core / Prime Commercial)', 1.000, 5.00, 12000.00 FROM jurisdictions WHERE jurisdiction_code = 'KA-BLR-BBMP'
ON DUPLICATE KEY UPDATE default_unit_rate = VALUES(default_unit_rate);

INSERT INTO jurisdiction_zones (jurisdiction_id, zone_code, zone_name, zone_multiplier, default_unit_rate, guidance_value_per_sqft)
SELECT id, 'ZONE-B', 'Zone B (Established Urban)', 1.000, 4.00, 9000.00 FROM jurisdictions WHERE jurisdiction_code = 'KA-BLR-BBMP'
ON DUPLICATE KEY UPDATE default_unit_rate = VALUES(default_unit_rate);

INSERT INTO jurisdiction_zones (jurisdiction_id, zone_code, zone_name, zone_multiplier, default_unit_rate, guidance_value_per_sqft)
SELECT id, 'ZONE-C', 'Zone C (Mid-Tier Residential)', 1.000, 3.60, 7000.00 FROM jurisdictions WHERE jurisdiction_code = 'KA-BLR-BBMP'
ON DUPLICATE KEY UPDATE default_unit_rate = VALUES(default_unit_rate);

INSERT INTO jurisdiction_zones (jurisdiction_id, zone_code, zone_name, zone_multiplier, default_unit_rate, guidance_value_per_sqft)
SELECT id, 'ZONE-D', 'Zone D (Developing Urban)', 1.000, 3.20, 5500.00 FROM jurisdictions WHERE jurisdiction_code = 'KA-BLR-BBMP'
ON DUPLICATE KEY UPDATE default_unit_rate = VALUES(default_unit_rate);

INSERT INTO jurisdiction_zones (jurisdiction_id, zone_code, zone_name, zone_multiplier, default_unit_rate, guidance_value_per_sqft)
SELECT id, 'ZONE-E', 'Zone E (Outer / Peripheral)', 1.000, 2.40, 4000.00 FROM jurisdictions WHERE jurisdiction_code = 'KA-BLR-BBMP'
ON DUPLICATE KEY UPDATE default_unit_rate = VALUES(default_unit_rate);

INSERT INTO jurisdiction_zones (jurisdiction_id, zone_code, zone_name, zone_multiplier, default_unit_rate, guidance_value_per_sqft)
SELECT id, 'ZONE-F', 'Zone F (Extended Peripheral)', 1.000, 2.00, 2800.00 FROM jurisdictions WHERE jurisdiction_code = 'KA-BLR-BBMP'
ON DUPLICATE KEY UPDATE default_unit_rate = VALUES(default_unit_rate);

-- Mumbai BMC Sample Capital Value Zones (Demo Ready Reckoner Tiers)
INSERT INTO jurisdiction_zones (jurisdiction_id, zone_code, zone_name, zone_multiplier, default_unit_rate, guidance_value_per_sqft)
SELECT id, 'MUM-ISLAND', 'Island City (Sample Circle Tier)', 1.000, NULL, 28000.00 FROM jurisdictions WHERE jurisdiction_code = 'MH-MUM-BMC'
ON DUPLICATE KEY UPDATE guidance_value_per_sqft = VALUES(guidance_value_per_sqft);

INSERT INTO jurisdiction_zones (jurisdiction_id, zone_code, zone_name, zone_multiplier, default_unit_rate, guidance_value_per_sqft)
SELECT id, 'MUM-WEST', 'Western Suburbs (Sample Circle Tier)', 1.000, NULL, 19500.00 FROM jurisdictions WHERE jurisdiction_code = 'MH-MUM-BMC'
ON DUPLICATE KEY UPDATE guidance_value_per_sqft = VALUES(guidance_value_per_sqft);

INSERT INTO jurisdiction_zones (jurisdiction_id, zone_code, zone_name, zone_multiplier, default_unit_rate, guidance_value_per_sqft)
SELECT id, 'MUM-EAST', 'Eastern Suburbs (Sample Circle Tier)', 1.000, NULL, 15000.00 FROM jurisdictions WHERE jurisdiction_code = 'MH-MUM-BMC'
ON DUPLICATE KEY UPDATE guidance_value_per_sqft = VALUES(guidance_value_per_sqft);

-- Chennai GCC Sample ARV Zones
INSERT INTO jurisdiction_zones (jurisdiction_id, zone_code, zone_name, zone_multiplier, default_unit_rate, guidance_value_per_sqft)
SELECT id, 'CHN-CORE', 'Chennai Central Circle (Sample)', 1.000, 18.00, NULL FROM jurisdictions WHERE jurisdiction_code = 'TN-CHN-GCC'
ON DUPLICATE KEY UPDATE default_unit_rate = VALUES(default_unit_rate);

INSERT INTO jurisdiction_zones (jurisdiction_id, zone_code, zone_name, zone_multiplier, default_unit_rate, guidance_value_per_sqft)
SELECT id, 'CHN-NORTH', 'Chennai North Circle (Sample)', 0.900, 14.00, NULL FROM jurisdictions WHERE jurisdiction_code = 'TN-CHN-GCC'
ON DUPLICATE KEY UPDATE default_unit_rate = VALUES(default_unit_rate);

INSERT INTO jurisdiction_zones (jurisdiction_id, zone_code, zone_name, zone_multiplier, default_unit_rate, guidance_value_per_sqft)
SELECT id, 'CHN-SOUTH', 'Chennai South Circle (Sample)', 1.050, 16.00, NULL FROM jurisdictions WHERE jurisdiction_code = 'TN-CHN-GCC'
ON DUPLICATE KEY UPDATE default_unit_rate = VALUES(default_unit_rate);

-- 7. Seed Additional Sample Wards for New Jurisdictions (Preserving W01-W05 untouched)
INSERT INTO wards (jurisdiction_id, ward_code, ward_name, zone, ward_multiplier)
SELECT id, 'BLR-W112', 'Ward 112 - Domlur (BBMP)', 'Zone B (Established Urban)', 1.00 FROM jurisdictions WHERE jurisdiction_code = 'KA-BLR-BBMP'
ON DUPLICATE KEY UPDATE zone = VALUES(zone);

INSERT INTO wards (jurisdiction_id, ward_code, ward_name, zone, ward_multiplier)
SELECT id, 'BLR-W150', 'Ward 150 - Bellandur (BBMP)', 'Zone C (Mid-Tier Residential)', 1.00 FROM jurisdictions WHERE jurisdiction_code = 'KA-BLR-BBMP'
ON DUPLICATE KEY UPDATE zone = VALUES(zone);

INSERT INTO wards (jurisdiction_id, ward_code, ward_name, zone, ward_multiplier)
SELECT id, 'MUM-A', 'A Ward - Colaba / Fort (BMC)', 'Island City (Sample Circle Tier)', 1.00 FROM jurisdictions WHERE jurisdiction_code = 'MH-MUM-BMC'
ON DUPLICATE KEY UPDATE zone = VALUES(zone);

INSERT INTO wards (jurisdiction_id, ward_code, ward_name, zone, ward_multiplier)
SELECT id, 'MUM-KW', 'K/West Ward - Andheri West (BMC)', 'Western Suburbs (Sample Circle Tier)', 1.00 FROM jurisdictions WHERE jurisdiction_code = 'MH-MUM-BMC'
ON DUPLICATE KEY UPDATE zone = VALUES(zone);

INSERT INTO wards (jurisdiction_id, ward_code, ward_name, zone, ward_multiplier)
SELECT id, 'CHN-121', 'Division 121 - Mylapore (GCC)', 'Chennai Central Circle (Sample)', 1.00 FROM jurisdictions WHERE jurisdiction_code = 'TN-CHN-GCC'
ON DUPLICATE KEY UPDATE zone = VALUES(zone);

-- 8. Seed Versioned Rule Snapshots (Separating Official Reference Schedules from Demo Presets)
INSERT INTO tax_rule_versions (
  jurisdiction_id, version_code, assessment_method, rule_source_type, source_citation,
  assessment_year, effective_from, is_active, rules_config_json
)
SELECT
  id, 'DEMO-UAV-v1', 'UAV', 'DEMO_PRESET',
  'Prototype demonstration parameters only — not official statutory municipal rates',
  '2026-27', '2026-04-01', 1,
  '{"methodology":"UAV","uavMonthsFactor":1,"taxOnAnnualValuePct":{"Residential":100,"Mixed Use":100,"Commercial":100,"Industrial":100},"usageRates":{"Residential":2.5,"Mixed Use":4.0,"Commercial":6.0,"Industrial":7.5},"constructionMultipliers":{"RCC":1.2,"Semi-Pucca":1.0,"Kutcha":0.7},"floorIncrementPct":15,"depreciationPerYearPct":0,"maxDepreciationCapPct":0,"arvStandardDeductionPct":0,"defaultMonthlyRentPerSqFt":0,"defaultGuidanceValuePerSqFt":0,"selfOccupiedRateFactor":1.0,"selfOccupiedRebatePct":10,"earlyRebatePct":0,"earlyRebateDeadline":"2026-05-31","latePenaltyPctPerMonth":2,"annualInterestPct":24,"maxPenaltyMonths":12,"assessmentDueDate":"2026-06-30","cesses":[{"name":"Water & Sanitation Cess","pct":12},{"name":"Street & Fire Cess","pct":5}],"notes":"Generic Pan-India Demonstration Preset preserving legacy v4 calculations."}'
FROM jurisdictions WHERE jurisdiction_code = 'ULB-GEN-DEMO'
ON DUPLICATE KEY UPDATE rules_config_json = VALUES(rules_config_json);

INSERT INTO tax_rule_versions (
  jurisdiction_id, version_code, assessment_method, rule_source_type, source_citation,
  assessment_year, effective_from, is_active, rules_config_json
)
SELECT
  id, 'BBMP-UAV-SAS-REF', 'UAV', 'OFFICIAL_VERIFIED_REF',
  'BBMP Act, 2020 Sec. 144 & bbmptax.karnataka.gov.in SAS UAV Schedule (Zones A-F, 10-month GAV, 20%/25% tax, 24% Cess, 5% Early Rebate; verify commercial annexure)',
  '2026-27', '2026-04-01', 1,
  '{"methodology":"UAV","uavMonthsFactor":10,"taxOnAnnualValuePct":{"Residential":20,"Mixed Use":22.5,"Commercial":25,"Industrial":25},"usageRates":{"Residential":5.0,"Mixed Use":7.5,"Commercial":10.0,"Industrial":8.0},"constructionMultipliers":{"RCC":1.0,"Semi-Pucca":0.85,"Kutcha":0.6},"floorIncrementPct":0,"depreciationPerYearPct":1.5,"maxDepreciationCapPct":30,"arvStandardDeductionPct":0,"defaultMonthlyRentPerSqFt":0,"defaultGuidanceValuePerSqFt":7000,"selfOccupiedRateFactor":0.5,"selfOccupiedRebatePct":0,"earlyRebatePct":5,"earlyRebateDeadline":"2026-05-31","latePenaltyPctPerMonth":1.25,"annualInterestPct":15,"maxPenaltyMonths":60,"assessmentDueDate":"2026-06-30","cesses":[{"name":"Health Cess (15%)","pct":15},{"name":"Library Cess (6%)","pct":6},{"name":"Beggary Cess (3%)","pct":3}],"notes":"Bengaluru BBMP UAV formula: [(BuiltUp + Parking) x Zone UAV x 10 - Age Depreciation] x Tax% + 24% Statutory Cesses."}'
FROM jurisdictions WHERE jurisdiction_code = 'KA-BLR-BBMP'
ON DUPLICATE KEY UPDATE rules_config_json = VALUES(rules_config_json);

INSERT INTO tax_rule_versions (
  jurisdiction_id, version_code, assessment_method, rule_source_type, source_citation,
  assessment_year, effective_from, is_active, rules_config_json
)
SELECT
  id, 'BBMP-GV-2024-DRAFT', 'CV', 'DEMO_PRESET',
  'BBMP Amendment Act 2024 Guidance-Value Draft Parameters (0.1% Self-Occ / 0.2% Tenanted / 0.5% Commercial) — verify Gazette notification before production use',
  '2026-27', '2026-04-01', 0,
  '{"methodology":"CV","uavMonthsFactor":1,"taxOnAnnualValuePct":{"Residential":100,"Mixed Use":100,"Commercial":100,"Industrial":100},"usageRates":{"Residential":0.2,"Mixed Use":0.35,"Commercial":0.5,"Industrial":0.5},"constructionMultipliers":{"RCC":1.0,"Semi-Pucca":0.9,"Kutcha":0.7},"floorIncrementPct":0,"depreciationPerYearPct":0.5,"maxDepreciationCapPct":20,"arvStandardDeductionPct":0,"defaultMonthlyRentPerSqFt":0,"defaultGuidanceValuePerSqFt":7000,"selfOccupiedRateFactor":0.5,"selfOccupiedRebatePct":0,"earlyRebatePct":5,"earlyRebateDeadline":"2026-05-31","latePenaltyPctPerMonth":1.25,"annualInterestPct":15,"maxPenaltyMonths":60,"assessmentDueDate":"2026-06-30","cesses":[{"name":"Health Cess (15%)","pct":15},{"name":"Library Cess (6%)","pct":6},{"name":"Beggary Cess (3%)","pct":3}],"notes":"Alternate inactive draft version showing Capital/Guidance-Value tier comparison under BBMP."}'
FROM jurisdictions WHERE jurisdiction_code = 'KA-BLR-BBMP'
ON DUPLICATE KEY UPDATE rules_config_json = VALUES(rules_config_json);

INSERT INTO tax_rule_versions (
  jurisdiction_id, version_code, assessment_method, rule_source_type, source_citation,
  assessment_year, effective_from, is_active, rules_config_json
)
SELECT
  id, 'BMC-CV-SAMPLE-v1', 'CV', 'DEMO_PRESET',
  'Sample Capital Value (Ready Reckoner) template based on MoHUA/MMC framework — placeholder rates only, not official BMC tariff',
  '2026-27', '2026-04-01', 1,
  '{"methodology":"CV","uavMonthsFactor":1,"taxOnAnnualValuePct":{"Residential":100,"Mixed Use":100,"Commercial":100,"Industrial":100},"usageRates":{"Residential":0.45,"Mixed Use":0.85,"Commercial":1.50,"Industrial":1.20},"constructionMultipliers":{"RCC":1.0,"Semi-Pucca":0.85,"Kutcha":0.6},"floorIncrementPct":5,"depreciationPerYearPct":0.5,"maxDepreciationCapPct":20,"arvStandardDeductionPct":0,"defaultMonthlyRentPerSqFt":0,"defaultGuidanceValuePerSqFt":19500,"selfOccupiedRateFactor":1.0,"selfOccupiedRebatePct":0,"earlyRebatePct":0,"earlyRebateDeadline":"2026-05-31","latePenaltyPctPerMonth":2,"annualInterestPct":24,"maxPenaltyMonths":12,"assessmentDueDate":"2026-06-30","cesses":[{"name":"Civic Services Cess (Sample)","pct":10},{"name":"Street & Education Cess (Sample)","pct":5}],"notes":"Capital Value method: Area x Circle/Ready Reckoner Rate x Weight Factors x Category Rate% + Cesses."}'
FROM jurisdictions WHERE jurisdiction_code = 'MH-MUM-BMC'
ON DUPLICATE KEY UPDATE rules_config_json = VALUES(rules_config_json);

INSERT INTO tax_rule_versions (
  jurisdiction_id, version_code, assessment_method, rule_source_type, source_citation,
  assessment_year, effective_from, is_active, rules_config_json
)
SELECT
  id, 'GCC-ARV-SAMPLE-v1', 'ARV', 'DEMO_PRESET',
  'Sample Annual Rental Value (ARV) template based on MoHUA/TN ULB framework — placeholder rates only, not official Chennai schedule',
  '2026-27', '2026-04-01', 1,
  '{"methodology":"ARV","uavMonthsFactor":12,"taxOnAnnualValuePct":{"Residential":100,"Mixed Use":100,"Commercial":100,"Industrial":100},"usageRates":{"Residential":12.0,"Mixed Use":18.0,"Commercial":25.0,"Industrial":22.0},"constructionMultipliers":{"RCC":1.0,"Semi-Pucca":0.9,"Kutcha":0.7},"floorIncrementPct":0,"depreciationPerYearPct":0,"maxDepreciationCapPct":0,"arvStandardDeductionPct":10,"defaultMonthlyRentPerSqFt":16,"defaultGuidanceValuePerSqFt":0,"selfOccupiedRateFactor":0.75,"selfOccupiedRebatePct":0,"earlyRebatePct":5,"earlyRebateDeadline":"2026-04-30","latePenaltyPctPerMonth":2,"annualInterestPct":24,"maxPenaltyMonths":12,"assessmentDueDate":"2026-06-30","cesses":[{"name":"Library Cess (Sample)","pct":10},{"name":"Drainage Cess (Sample)","pct":5}],"notes":"ARV method: (Annual Rental Value - 10% Statutory Repair Deduction) x Tax Rate% + Cesses."}'
FROM jurisdictions WHERE jurisdiction_code = 'TN-CHN-GCC'
ON DUPLICATE KEY UPDATE rules_config_json = VALUES(rules_config_json);

-- 9. Safely Backfill Existing v4 Records (No existing data altered or lost)
SET @default_jur_id := (SELECT id FROM jurisdictions WHERE jurisdiction_code = 'ULB-GEN-DEMO' LIMIT 1);
SET @default_ver_id := (SELECT id FROM tax_rule_versions WHERE jurisdiction_id = @default_jur_id AND version_code = 'DEMO-UAV-v1' LIMIT 1);

UPDATE wards SET jurisdiction_id = @default_jur_id WHERE jurisdiction_id IS NULL;
UPDATE properties SET jurisdiction_id = @default_jur_id WHERE jurisdiction_id IS NULL;
UPDATE properties SET rule_version_id = @default_ver_id WHERE rule_version_id IS NULL;
UPDATE property_assessments SET
  jurisdiction_id = COALESCE(jurisdiction_id, @default_jur_id),
  rule_version_id = COALESCE(rule_version_id, @default_ver_id),
  assessment_method = COALESCE(assessment_method, 'UAV'),
  rule_source_type = COALESCE(rule_source_type, 'DEMO_PRESET');
