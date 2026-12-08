-- ============================================================================
-- Digital House Tax System v3 - Official Municipal Prototype Schema
-- Compatible with MySQL 5.7+ / MariaDB (XAMPP phpMyAdmin)
-- ============================================================================

CREATE DATABASE IF NOT EXISTS digital_house_tax
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE digital_house_tax;

-- 1. Users & Role-Based Access Control (5 Official Roles)
CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(60) NOT NULL UNIQUE,
  full_name VARCHAR(120) NOT NULL,
  email VARCHAR(150) DEFAULT NULL UNIQUE,
  phone VARCHAR(20) DEFAULT NULL,
  password_hash VARCHAR(255) DEFAULT NULL,
  google_sub VARCHAR(120) DEFAULT NULL UNIQUE,
  auth_provider ENUM('local', 'google', 'both') NOT NULL DEFAULT 'local',
  preferred_language VARCHAR(16) NOT NULL DEFAULT 'en',
  role ENUM('super_admin', 'municipal_officer', 'tax_inspector', 'cashier', 'citizen') NOT NULL DEFAULT 'citizen',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- 2. Configurable Municipal Tax Rules (Prototype Values — Admin Configurable)
CREATE TABLE IF NOT EXISTS tax_rules (
  id INT PRIMARY KEY DEFAULT 1,
  municipality_name VARCHAR(160) NOT NULL DEFAULT 'Municipal Corporation — Department of Revenue & Property Tax',
  usage_rates_json TEXT NOT NULL,
  construction_multipliers_json TEXT NOT NULL,
  floor_increment_pct DECIMAL(5,2) NOT NULL DEFAULT 15.00,
  water_cess_pct DECIMAL(5,2) NOT NULL DEFAULT 12.00,
  fire_cess_pct DECIMAL(5,2) NOT NULL DEFAULT 5.00,
  self_occupied_rebate_pct DECIMAL(5,2) NOT NULL DEFAULT 10.00,
  late_penalty_pct_per_month DECIMAL(5,2) NOT NULL DEFAULT 2.00,
  assessment_due_date DATE NOT NULL DEFAULT '2026-06-30',
  updated_by INT DEFAULT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_tax_rules_user FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

INSERT INTO tax_rules (
  id, municipality_name, usage_rates_json, construction_multipliers_json,
  floor_increment_pct, water_cess_pct, fire_cess_pct,
  self_occupied_rebate_pct, late_penalty_pct_per_month, assessment_due_date
) VALUES (
  1,
  'Municipal Corporation — Department of Revenue & Property Tax',
  '{"Residential":2.5,"Mixed Use":4.0,"Commercial":6.0,"Industrial":7.5}',
  '{"RCC":1.2,"Semi-Pucca":1.0,"Kutcha":0.7}',
  15.00, 12.00, 5.00, 10.00, 2.00, '2026-06-30'
) ON DUPLICATE KEY UPDATE id = VALUES(id);

-- 3. Properties Table
CREATE TABLE IF NOT EXISTS properties (
  id INT AUTO_INCREMENT PRIMARY KEY,
  property_code VARCHAR(30) NOT NULL UNIQUE,
  assessment_number VARCHAR(40) DEFAULT NULL,
  jurisdiction_id INT DEFAULT NULL,
  rule_version_id INT DEFAULT NULL,
  owner_user_id INT DEFAULT NULL,
  owner_name VARCHAR(120) NOT NULL,
  phone VARCHAR(20) NOT NULL,
  email VARCHAR(150) DEFAULT NULL,
  ward VARCHAR(60) NOT NULL,
  zone VARCHAR(60) NOT NULL DEFAULT 'Central Zone',
  district VARCHAR(80) DEFAULT NULL,
  assessment_year VARCHAR(20) NOT NULL DEFAULT '2026-27',
  address VARCHAR(255) NOT NULL,
  property_type ENUM('Residential', 'Commercial', 'Mixed Use', 'Industrial') NOT NULL,
  property_usage VARCHAR(60) NOT NULL DEFAULT 'Self-Occupied',
  occupancy_classification VARCHAR(60) DEFAULT NULL,
  construction_type ENUM('RCC', 'Semi-Pucca', 'Kutcha') NOT NULL,
  area_sqft INT NOT NULL,
  land_area_sqft INT DEFAULT NULL,
  parking_sqft INT NOT NULL DEFAULT 0,
  guidance_value_per_sqft DECIMAL(12,2) DEFAULT NULL,
  annual_rent_value DECIMAL(12,2) DEFAULT NULL,
  floors INT NOT NULL DEFAULT 1,
  construction_year SMALLINT DEFAULT NULL,
  self_occupied TINYINT(1) NOT NULL DEFAULT 1,
  exemption_category VARCHAR(60) NOT NULL DEFAULT 'None',
  base_tax INT NOT NULL DEFAULT 0,
  rebate_amount INT NOT NULL DEFAULT 0,
  penalty_amount INT NOT NULL DEFAULT 0,
  total_tax INT NOT NULL,
  tax_breakdown_json TEXT NOT NULL,
  property_status ENUM('Active', 'Pending Verification', 'Under Appeal', 'Rejected', 'Archived') NOT NULL DEFAULT 'Active',
  status ENUM('Pending', 'Paid', 'Overdue') NOT NULL DEFAULT 'Pending',
  due_date DATE NOT NULL DEFAULT '2026-06-30',
  registered_at DATE NOT NULL DEFAULT '2026-04-01',
  created_by INT DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_properties_owner FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_properties_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- 4. Property Ownership History
CREATE TABLE IF NOT EXISTS property_ownership_history (
  id INT AUTO_INCREMENT PRIMARY KEY,
  property_id INT NOT NULL,
  previous_owner VARCHAR(120) NOT NULL,
  new_owner VARCHAR(120) NOT NULL,
  transfer_reason VARCHAR(255) DEFAULT NULL,
  changed_by VARCHAR(100) NOT NULL,
  changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_ownership_property FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 5. Property Documents
CREATE TABLE IF NOT EXISTS property_documents (
  id INT AUTO_INCREMENT PRIMARY KEY,
  property_id INT NOT NULL,
  doc_type VARCHAR(80) NOT NULL,
  file_name VARCHAR(200) NOT NULL,
  mime_type VARCHAR(100) NOT NULL,
  file_size INT NOT NULL DEFAULT 0,
  stored_path VARCHAR(255) NOT NULL,
  uploaded_by VARCHAR(100) NOT NULL,
  uploaded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  verification_status ENUM('Pending', 'Verified', 'Rejected') NOT NULL DEFAULT 'Pending',
  verified_by VARCHAR(80) DEFAULT NULL,
  verified_at DATETIME DEFAULT NULL,
  CONSTRAINT fk_docs_property FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 6. Property Assessment History
CREATE TABLE IF NOT EXISTS property_assessments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  property_id INT NOT NULL,
  jurisdiction_id INT DEFAULT NULL,
  rule_version_id INT DEFAULT NULL,
  assessment_method VARCHAR(20) DEFAULT NULL,
  rule_source_type VARCHAR(30) DEFAULT NULL,
  assessment_year VARCHAR(20) NOT NULL,
  assessed_amount INT NOT NULL,
  rebate_amount INT NOT NULL DEFAULT 0,
  penalty_amount INT NOT NULL DEFAULT 0,
  breakdown_json TEXT NOT NULL,
  assessed_by VARCHAR(100) NOT NULL,
  assessed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_assessments_property FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 7. Payments Table (Verified Sandbox / Counter Transactions)
CREATE TABLE IF NOT EXISTS payments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  property_id INT NOT NULL,
  receipt_no VARCHAR(40) NOT NULL UNIQUE,
  transaction_id VARCHAR(60) NOT NULL UNIQUE,
  assessment_year VARCHAR(20) NOT NULL DEFAULT '2026-27',
  base_tax_paid INT NOT NULL DEFAULT 0,
  rebate_applied INT NOT NULL DEFAULT 0,
  penalty_paid INT NOT NULL DEFAULT 0,
  amount INT NOT NULL,
  payment_method VARCHAR(80) NOT NULL,
  gateway_mode ENUM('sandbox', 'counter') NOT NULL DEFAULT 'sandbox',
  gateway_status ENUM('verified') NOT NULL DEFAULT 'verified',
  remarks VARCHAR(255) DEFAULT NULL,
  collected_by VARCHAR(100) DEFAULT NULL,
  paid_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_payments_property FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 8. Citizen Grievances, Tax Correction Requests & Assessment Appeals
CREATE TABLE IF NOT EXISTS grievances (
  id INT AUTO_INCREMENT PRIMARY KEY,
  application_no VARCHAR(40) NOT NULL UNIQUE,
  property_code VARCHAR(30) NOT NULL,
  submitted_by_user_id INT DEFAULT NULL,
  applicant_name VARCHAR(120) NOT NULL,
  request_type ENUM('Grievance / Complaint', 'Tax Correction Request', 'Assessment Appeal', 'Assessment Objection', 'Mutation Request', 'Tax Exemption Request') NOT NULL,
  subject VARCHAR(180) NOT NULL,
  description TEXT NOT NULL,
  status ENUM('Submitted', 'Under Review', 'Approved', 'Rejected', 'Resolved') NOT NULL DEFAULT 'Submitted',
  officer_remarks VARCHAR(255) DEFAULT NULL,
  pre_deposit_amount INT NOT NULL DEFAULT 0,
  handled_by VARCHAR(100) DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_grievance_user FOREIGN KEY (submitted_by_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- 9. Append-Only Audit Logs (Protected against update/delete in API)
CREATE TABLE IF NOT EXISTS audit_logs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  actor_user_id INT DEFAULT NULL,
  actor_username VARCHAR(80) NOT NULL,
  actor_role VARCHAR(40) NOT NULL,
  action_type VARCHAR(60) NOT NULL,
  entity_type VARCHAR(60) NOT NULL,
  entity_id VARCHAR(60) NOT NULL,
  summary VARCHAR(255) NOT NULL,
  details_json TEXT DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- 10. Wards & Inspector Assignments
CREATE TABLE IF NOT EXISTS wards (
  id INT AUTO_INCREMENT PRIMARY KEY,
  jurisdiction_id INT DEFAULT NULL,
  zone_id INT DEFAULT NULL,
  ward_code VARCHAR(20) NOT NULL UNIQUE,
  ward_name VARCHAR(80) NOT NULL UNIQUE,
  zone VARCHAR(60) NOT NULL,
  ward_multiplier DECIMAL(5,2) NOT NULL DEFAULT 1.00,
  assigned_inspector_id INT DEFAULT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_wards_inspector FOREIGN KEY (assigned_inspector_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

INSERT INTO wards (ward_code, ward_name, zone, ward_multiplier)
VALUES
  ('W01', 'Ward 1 - Central', 'Central Zone', 1.00),
  ('W02', 'Ward 2 - North', 'North Zone', 1.00),
  ('W03', 'Ward 3 - South', 'South Zone', 1.00),
  ('W04', 'Ward 4 - East', 'East Zone', 1.00),
  ('W05', 'Ward 5 - West', 'West Zone', 1.00)
ON DUPLICATE KEY UPDATE zone = VALUES(zone);

-- 11. Property Inspections (Tax Inspector Workflow)
CREATE TABLE IF NOT EXISTS property_inspections (
  id INT AUTO_INCREMENT PRIMARY KEY,
  property_id INT NOT NULL,
  inspector_user_id INT DEFAULT NULL,
  inspector_username VARCHAR(80) NOT NULL,
  inspection_status ENUM('Scheduled', 'Verified', 'Discrepancy Found') NOT NULL DEFAULT 'Verified',
  recommended_area_sqft INT DEFAULT NULL,
  recommended_type VARCHAR(40) DEFAULT NULL,
  remarks TEXT NOT NULL,
  inspected_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_inspections_property FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE,
  CONSTRAINT fk_inspections_user FOREIGN KEY (inspector_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- 12. Receipts Table (Dedicated Official Verification Identifier)
CREATE TABLE IF NOT EXISTS receipts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  receipt_no VARCHAR(40) NOT NULL UNIQUE,
  payment_id INT NOT NULL,
  property_id INT NOT NULL,
  verification_hash VARCHAR(64) NOT NULL,
  issued_to VARCHAR(120) NOT NULL,
  total_amount INT NOT NULL,
  issued_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_receipts_payment FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE CASCADE,
  CONSTRAINT fk_receipts_property FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 13. Payment Reconciliations (Cashier Workflow)
CREATE TABLE IF NOT EXISTS payment_reconciliations (
  id INT AUTO_INCREMENT PRIMARY KEY,
  payment_id INT NOT NULL UNIQUE,
  cashier_user_id INT DEFAULT NULL,
  cashier_username VARCHAR(80) NOT NULL,
  status ENUM('Pending', 'Reconciled', 'Discrepancy') NOT NULL DEFAULT 'Reconciled',
  remarks VARCHAR(255) DEFAULT NULL,
  reconciled_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_recon_payment FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE CASCADE,
  CONSTRAINT fk_recon_user FOREIGN KEY (cashier_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- 14. Refund Requests Workflow
CREATE TABLE IF NOT EXISTS refund_requests (
  id INT AUTO_INCREMENT PRIMARY KEY,
  refund_no VARCHAR(40) NOT NULL UNIQUE,
  payment_id INT NOT NULL,
  property_code VARCHAR(30) NOT NULL,
  requested_by_user_id INT DEFAULT NULL,
  amount INT NOT NULL,
  reason VARCHAR(255) NOT NULL,
  status ENUM('Submitted', 'Under Review', 'Approved', 'Rejected', 'Refunded') NOT NULL DEFAULT 'Submitted',
  officer_remarks VARCHAR(255) DEFAULT NULL,
  handled_by VARCHAR(80) DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_refund_payment FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE CASCADE,
  CONSTRAINT fk_refund_user FOREIGN KEY (requested_by_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- 15. Persistent Notifications Table
CREATE TABLE IF NOT EXISTS notifications (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT DEFAULT NULL,
  role_target VARCHAR(40) DEFAULT NULL,
  property_code VARCHAR(30) DEFAULT NULL,
  category VARCHAR(60) NOT NULL,
  message VARCHAR(255) NOT NULL,
  is_read TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_notif_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 16. Login Attempt Rate Limiting Table
CREATE TABLE IF NOT EXISTS login_attempts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  username_key VARCHAR(120) NOT NULL,
  ip_address VARCHAR(45) NOT NULL,
  failed_count INT NOT NULL DEFAULT 0,
  locked_until DATETIME DEFAULT NULL,
  last_attempt_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_login_attempt (username_key, ip_address)
) ENGINE=InnoDB;

-- Performance Indexes
CREATE INDEX idx_properties_ward ON properties(ward);
CREATE INDEX idx_properties_status ON properties(status);
CREATE INDEX idx_payments_paid_at ON payments(paid_at);
CREATE INDEX idx_grievances_prop_code ON grievances(property_code);
CREATE INDEX idx_audit_created_at ON audit_logs(created_at);

-- Users table starts empty so the first user must register and set a password first.

-- Fictional Demo Properties
INSERT INTO properties (
  property_code, owner_name, phone, email, ward, zone, assessment_year, address,
  property_type, property_usage, construction_type, area_sqft, floors, self_occupied,
  exemption_category, base_tax, rebate_amount, penalty_amount, total_tax, tax_breakdown_json,
  property_status, status, due_date, registered_at
) VALUES
  ('HTX-2026-101', 'Preamkumar', '9876543210', 'preamkumar@example.com', 'Ward 1 - Central', 'Central Zone', '2026-27',
   '14, Gandhi Nagar Main Road', 'Residential', 'Self-Occupied', 'RCC', 1200, 2, 1, 'None',
   3726, 414, 0, 4359,
   '{"usageRate":2.5,"constructionMultiplier":1.2,"floorFactor":1.15,"grossBaseTax":4140,"rebate":414,"exemptionDiscount":0,"netBaseTax":3726,"waterCess":447,"fireCess":186,"penalty":0,"totalTax":4359}',
   'Active', 'Paid', '2026-06-30', '2026-04-02'),
  ('HTX-2026-102', 'Gowthami', '9845012345', 'gowthami@example.com', 'Ward 2 - North', 'North Zone', '2026-27',
   '22B, Lake View Colony', 'Commercial', 'Commercial Retail', 'RCC', 1800, 1, 0, 'None',
   12960, 0, 1516, 16679,
   '{"usageRate":6,"constructionMultiplier":1.2,"floorFactor":1,"grossBaseTax":12960,"rebate":0,"exemptionDiscount":0,"netBaseTax":12960,"waterCess":1555,"fireCess":648,"penalty":1516,"totalTax":16679}',
   'Active', 'Overdue', '2026-06-30', '2026-04-05'),
  ('HTX-2026-103', 'Mohammed Imran', '9912345678', 'imran@example.com', 'Ward 3 - South', 'South Zone', '2026-27',
   '8/42, Market Cross Street', 'Mixed Use', 'Rented / Tenanted', 'Semi-Pucca', 1500, 2, 1, 'None',
   6210, 690, 0, 7266,
   '{"usageRate":4,"constructionMultiplier":1,"floorFactor":1.15,"grossBaseTax":6900,"rebate":690,"exemptionDiscount":0,"netBaseTax":6210,"waterCess":745,"fireCess":311,"penalty":0,"totalTax":7266}',
   'Active', 'Paid', '2026-06-30', '2026-04-08'),
  ('HTX-2026-104', 'Lakshmi Devi', '9700112233', 'lakshmi@example.com', 'Ward 4 - East', 'East Zone', '2026-27',
   'Plot 9, Temple Avenue', 'Residential', 'Self-Occupied', 'Semi-Pucca', 900, 1, 1, 'Senior Citizen (5%)',
   1924, 326, 0, 2251,
   '{"usageRate":2.5,"constructionMultiplier":1,"floorFactor":1,"grossBaseTax":2250,"rebate":225,"exemptionDiscount":101,"netBaseTax":1924,"waterCess":231,"fireCess":96,"penalty":0,"totalTax":2251}',
   'Active', 'Pending', '2026-12-31', '2026-05-11'),
  ('HTX-2026-105', 'Vikram Enterprises', '9611223344', 'vikram@example.com', 'Ward 5 - West', 'West Zone', '2026-27',
   'Industrial Estate Phase II, Unit 5', 'Industrial', 'Warehouse / Factory', 'RCC', 2500, 1, 0, 'None',
   22500, 0, 2633, 28958,
   '{"usageRate":7.5,"constructionMultiplier":1.2,"floorFactor":1,"grossBaseTax":22500,"rebate":0,"exemptionDiscount":0,"netBaseTax":22500,"waterCess":2700,"fireCess":1125,"penalty":2633,"totalTax":28958}',
   'Active', 'Overdue', '2026-06-30', '2026-04-14')
ON DUPLICATE KEY UPDATE owner_name = VALUES(owner_name);

-- Fictional Demo Payments
INSERT INTO payments (
  property_id, receipt_no, transaction_id, assessment_year,
  base_tax_paid, rebate_applied, penalty_paid, amount,
  payment_method, gateway_mode, gateway_status, remarks, collected_by, paid_at
)
SELECT id, 'RCPT-2026-8401', 'TXN-SBX-20260412-8401', '2026-27',
  3726, 414, 0, total_tax,
  'UPI Sandbox (Verified)', 'sandbox', 'verified', 'Annual property tax settlement', 'Self-Service Portal', '2026-04-12 10:30:00'
FROM properties WHERE property_code = 'HTX-2026-101'
ON DUPLICATE KEY UPDATE amount = VALUES(amount);

INSERT INTO payments (
  property_id, receipt_no, transaction_id, assessment_year,
  base_tax_paid, rebate_applied, penalty_paid, amount,
  payment_method, gateway_mode, gateway_status, remarks, collected_by, paid_at
)
SELECT id, 'RCPT-2026-8402', 'TXN-SBX-20260503-8402', '2026-27',
  6210, 690, 0, total_tax,
  'Net Banking Sandbox (Verified)', 'sandbox', 'verified', 'Annual settlement', 'Self-Service Portal', '2026-05-03 15:15:00'
FROM properties WHERE property_code = 'HTX-2026-103'
ON DUPLICATE KEY UPDATE amount = VALUES(amount);

-- Seed Receipts for Sample Payments
INSERT INTO receipts (receipt_no, payment_id, property_id, verification_hash, issued_to, total_amount, issued_at)
SELECT
  pay.receipt_no,
  pay.id,
  pay.property_id,
  SHA2(CONCAT(pay.receipt_no, '|', pay.transaction_id, '|', pay.amount), 256),
  prop.owner_name,
  pay.amount,
  pay.paid_at
FROM payments pay
INNER JOIN properties prop ON prop.id = pay.property_id
ON DUPLICATE KEY UPDATE verification_hash = VALUES(verification_hash);

-- Fictional Sample Grievance
INSERT INTO grievances (
  application_no, property_code, applicant_name, request_type, subject, description, status
) VALUES (
  'APP-2026-301', 'HTX-2026-102', 'Gowthami', 'Tax Correction Request',
  'Verify built-up area measurement',
  'Requesting Tax Inspector re-measurement of ground floor commercial area from 1800 sq.ft to 1650 sq.ft.',
  'Under Review'
) ON DUPLICATE KEY UPDATE subject = VALUES(subject);

-- 17. Pan-India Multi-Jurisdiction & Versioned Tax Rule Tables (v5)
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

INSERT INTO jurisdictions (jurisdiction_code, state_name, city_name, ulb_name, ulb_type, governing_act)
VALUES
  ('ULB-GEN-DEMO', 'Pan-India (Demo)', 'Sample City', 'Generic Municipal Corporation (Demo Preset)', 'Demonstration ULB', 'Configurable ULB Demonstration Preset — Not Statutory'),
  ('KA-BLR-BBMP', 'Karnataka', 'Bengaluru', 'Bruhat Bengaluru Mahanagara Palike (BBMP)', 'Municipal Corporation', 'BBMP Act, 2020 (Section 144 & 2024 Rules)'),
  ('MH-MUM-BMC', 'Maharashtra', 'Mumbai', 'Brihanmumbai Municipal Corporation (Sample Template)', 'Municipal Corporation', 'Mumbai Municipal Corporation Act, 1888 (Capital Value Methodology)'),
  ('TN-CHN-GCC', 'Tamil Nadu', 'Chennai', 'Greater Chennai Corporation (Sample Template)', 'Municipal Corporation', 'Chennai City Municipal Corporation Act, 1919 / TN ULB Act (ARV)')
ON DUPLICATE KEY UPDATE ulb_name = VALUES(ulb_name);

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

INSERT INTO jurisdiction_zones (jurisdiction_id, zone_code, zone_name, zone_multiplier, default_unit_rate, guidance_value_per_sqft)
SELECT id, 'MUM-ISLAND', 'Island City (Sample Circle Tier)', 1.000, NULL, 28000.00 FROM jurisdictions WHERE jurisdiction_code = 'MH-MUM-BMC'
ON DUPLICATE KEY UPDATE guidance_value_per_sqft = VALUES(guidance_value_per_sqft);
INSERT INTO jurisdiction_zones (jurisdiction_id, zone_code, zone_name, zone_multiplier, default_unit_rate, guidance_value_per_sqft)
SELECT id, 'MUM-WEST', 'Western Suburbs (Sample Circle Tier)', 1.000, NULL, 19500.00 FROM jurisdictions WHERE jurisdiction_code = 'MH-MUM-BMC'
ON DUPLICATE KEY UPDATE guidance_value_per_sqft = VALUES(guidance_value_per_sqft);
INSERT INTO jurisdiction_zones (jurisdiction_id, zone_code, zone_name, zone_multiplier, default_unit_rate, guidance_value_per_sqft)
SELECT id, 'MUM-EAST', 'Eastern Suburbs (Sample Circle Tier)', 1.000, NULL, 15000.00 FROM jurisdictions WHERE jurisdiction_code = 'MH-MUM-BMC'
ON DUPLICATE KEY UPDATE guidance_value_per_sqft = VALUES(guidance_value_per_sqft);

INSERT INTO jurisdiction_zones (jurisdiction_id, zone_code, zone_name, zone_multiplier, default_unit_rate, guidance_value_per_sqft)
SELECT id, 'CHN-CORE', 'Chennai Central Circle (Sample)', 1.000, 18.00, NULL FROM jurisdictions WHERE jurisdiction_code = 'TN-CHN-GCC'
ON DUPLICATE KEY UPDATE default_unit_rate = VALUES(default_unit_rate);
INSERT INTO jurisdiction_zones (jurisdiction_id, zone_code, zone_name, zone_multiplier, default_unit_rate, guidance_value_per_sqft)
SELECT id, 'CHN-NORTH', 'Chennai North Circle (Sample)', 0.900, 14.00, NULL FROM jurisdictions WHERE jurisdiction_code = 'TN-CHN-GCC'
ON DUPLICATE KEY UPDATE default_unit_rate = VALUES(default_unit_rate);
INSERT INTO jurisdiction_zones (jurisdiction_id, zone_code, zone_name, zone_multiplier, default_unit_rate, guidance_value_per_sqft)
SELECT id, 'CHN-SOUTH', 'Chennai South Circle (Sample)', 1.050, 16.00, NULL FROM jurisdictions WHERE jurisdiction_code = 'TN-CHN-GCC'
ON DUPLICATE KEY UPDATE default_unit_rate = VALUES(default_unit_rate);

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

SET @default_jur_id := (SELECT id FROM jurisdictions WHERE jurisdiction_code = 'ULB-GEN-DEMO' LIMIT 1);
SET @default_ver_id := (SELECT id FROM tax_rule_versions WHERE jurisdiction_id = @default_jur_id AND version_code = 'DEMO-UAV-v1' LIMIT 1);
UPDATE wards SET jurisdiction_id = @default_jur_id WHERE jurisdiction_id IS NULL;
UPDATE properties SET jurisdiction_id = @default_jur_id WHERE jurisdiction_id IS NULL;
UPDATE properties SET rule_version_id = @default_ver_id WHERE rule_version_id IS NULL;
UPDATE properties SET assessment_number = CONCAT('ASS-', property_code) WHERE assessment_number IS NULL;

-- 18. National Portal Tables (v6: Demands, Mutations, Notices, Payments Telemetry, Helpdesk, Masters)
CREATE TABLE IF NOT EXISTS tax_demands (
  id INT AUTO_INCREMENT PRIMARY KEY,
  demand_no VARCHAR(40) NOT NULL UNIQUE,
  property_id INT NOT NULL,
  jurisdiction_id INT DEFAULT NULL,
  rule_version_id INT DEFAULT NULL,
  assessment_year VARCHAR(20) NOT NULL,
  principal_amount INT NOT NULL DEFAULT 0,
  rebate_amount INT NOT NULL DEFAULT 0,
  penalty_amount INT NOT NULL DEFAULT 0,
  interest_amount INT NOT NULL DEFAULT 0,
  net_demand_amount INT NOT NULL,
  paid_amount INT NOT NULL DEFAULT 0,
  due_date DATE NOT NULL,
  status ENUM('Unpaid', 'Partial', 'Paid', 'Overdue') NOT NULL DEFAULT 'Unpaid',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_demands_property FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE
) ENGINE=InnoDB;

INSERT INTO tax_demands (
  demand_no, property_id, jurisdiction_id, rule_version_id, assessment_year,
  principal_amount, rebate_amount, penalty_amount, net_demand_amount, paid_amount, due_date, status
)
SELECT
  CONCAT('DMD-', p.assessment_year, '-', p.property_code),
  p.id, p.jurisdiction_id, p.rule_version_id, p.assessment_year,
  p.base_tax, p.rebate_amount, p.penalty_amount, p.total_tax,
  CASE WHEN p.status = 'Paid' THEN p.total_tax ELSE 0 END,
  p.due_date,
  CASE WHEN p.status = 'Paid' THEN 'Paid' WHEN p.status = 'Overdue' THEN 'Overdue' ELSE 'Unpaid' END
FROM properties p
LEFT JOIN tax_demands td ON td.property_id = p.id AND td.assessment_year = p.assessment_year
WHERE td.id IS NULL;

CREATE TABLE IF NOT EXISTS mutation_requests (
  id INT AUTO_INCREMENT PRIMARY KEY,
  mutation_no VARCHAR(40) NOT NULL UNIQUE,
  property_id INT NOT NULL,
  property_code VARCHAR(30) NOT NULL,
  requested_by_user_id INT DEFAULT NULL,
  previous_owner VARCHAR(120) NOT NULL,
  proposed_owner VARCHAR(120) NOT NULL,
  proposed_phone VARCHAR(20) DEFAULT NULL,
  proposed_email VARCHAR(150) DEFAULT NULL,
  deed_ref_no VARCHAR(80) NOT NULL,
  transfer_reason VARCHAR(255) NOT NULL,
  arrears_cleared TINYINT(1) NOT NULL DEFAULT 0,
  status ENUM('Submitted', 'Under Review', 'Approved', 'Rejected') NOT NULL DEFAULT 'Submitted',
  officer_remarks VARCHAR(255) DEFAULT NULL,
  handled_by VARCHAR(80) DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_mutation_property FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE,
  CONSTRAINT fk_mutation_user FOREIGN KEY (requested_by_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS public_notices (
  id INT AUTO_INCREMENT PRIMARY KEY,
  notice_code VARCHAR(40) NOT NULL UNIQUE,
  jurisdiction_id INT DEFAULT NULL,
  category ENUM('Notification', 'Assessment', 'Payment Due', 'Rebate', 'Rule Amendment', 'Announcement', 'Circular', 'Maintenance') NOT NULL DEFAULT 'Announcement',
  title VARCHAR(200) NOT NULL,
  ref_no VARCHAR(80) NOT NULL,
  issuing_authority VARCHAR(160) NOT NULL,
  summary_text TEXT NOT NULL,
  publication_date DATE NOT NULL,
  effective_date DATE DEFAULT NULL,
  attachment_url VARCHAR(255) DEFAULT NULL,
  verification_status ENUM('OFFICIAL_VERIFIED', 'DEMO_ANNOUNCEMENT') NOT NULL DEFAULT 'DEMO_ANNOUNCEMENT',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by INT DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_pubnotice_user FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS municipal_notices (
  id INT AUTO_INCREMENT PRIMARY KEY,
  notice_no VARCHAR(40) NOT NULL UNIQUE,
  property_id INT NOT NULL,
  property_code VARCHAR(30) NOT NULL,
  notice_type ENUM('Show Cause Notice', 'Revised Demand Notice', 'Recovery Notice', 'Speaking Order') NOT NULL,
  subject VARCHAR(180) NOT NULL,
  notice_body TEXT NOT NULL,
  differential_amount INT NOT NULL DEFAULT 0,
  issued_by VARCHAR(80) NOT NULL,
  issued_date DATE NOT NULL,
  due_date DATE DEFAULT NULL,
  taxpayer_reply TEXT DEFAULT NULL,
  replied_at DATETIME DEFAULT NULL,
  status ENUM('Issued', 'Taxpayer Replied', 'Resolved', 'Escalated') NOT NULL DEFAULT 'Issued',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_mnotice_property FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS payment_attempts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  property_code VARCHAR(30) NOT NULL,
  transaction_ref VARCHAR(80) DEFAULT NULL,
  gateway_mode ENUM('sandbox', 'counter') NOT NULL DEFAULT 'sandbox',
  payment_method VARCHAR(80) DEFAULT NULL,
  attempt_amount INT NOT NULL DEFAULT 0,
  status ENUM('Failed', 'Cancelled', 'Duplicate Blocked', 'Verified') NOT NULL DEFAULT 'Failed',
  failure_reason VARCHAR(255) NOT NULL,
  attempted_by VARCHAR(80) DEFAULT NULL,
  attempted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS helpdesk_tickets (
  id INT AUTO_INCREMENT PRIMARY KEY,
  ticket_no VARCHAR(40) NOT NULL UNIQUE,
  user_id INT DEFAULT NULL,
  jurisdiction_id INT DEFAULT NULL,
  requester_name VARCHAR(120) NOT NULL,
  requester_email VARCHAR(150) NOT NULL,
  requester_phone VARCHAR(20) DEFAULT NULL,
  category VARCHAR(60) NOT NULL DEFAULT 'General Inquiry',
  subject VARCHAR(180) NOT NULL,
  description TEXT NOT NULL,
  status ENUM('Open', 'In Progress', 'Resolved', 'Closed') NOT NULL DEFAULT 'Open',
  staff_response TEXT DEFAULT NULL,
  handled_by VARCHAR(80) DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_ticket_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS system_masters (
  id INT AUTO_INCREMENT PRIMARY KEY,
  master_type ENUM('assessment_year', 'property_category', 'exemption_category', 'system_setting') NOT NULL,
  master_code VARCHAR(60) NOT NULL,
  master_label VARCHAR(160) NOT NULL,
  config_json TEXT DEFAULT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_master (master_type, master_code)
) ENGINE=InnoDB;

INSERT INTO public_notices (
  notice_code, jurisdiction_id, category, title, ref_no, issuing_authority,
  summary_text, publication_date, effective_date, attachment_url, verification_status
) VALUES
  ('NTC-2026-001', NULL, 'Announcement',
   'FY 2026-27 Property Tax Assessment & Prototype Testing Notice (Demo Schedule)',
   'DEMO/ULB/2026/01',
   'Digital House Tax System — Prototype Administration',
   'Property assessment cycle 2026-27 is open for multi-jurisdiction prototype testing across UAV, Capital Value (CV), and Annual Rental Value (ARV) configurations. Demo preset rates are non-statutory.',
   '2026-04-01', '2026-04-01', NULL, 'DEMO_ANNOUNCEMENT'),
  ('NTC-2026-002', (SELECT id FROM jurisdictions WHERE jurisdiction_code = 'KA-BLR-BBMP' LIMIT 1), 'Rebate',
   'Bengaluru BBMP Reference: 5% Early Lump-Sum Property Tax Rebate & SAS UAV Reference',
   'BBMP-ACT-2020-SEC144-REF',
   'Verified Public Portal Reference (bbmptax.karnataka.gov.in)',
   'Under Section 144 of the BBMP Act, 2020 and SAS portal notifications, lump-sum annual payment within the notified early window (commonly extended up to May 31 per Government notifications) carries a 5% rebate, with 24% statutory cesses on base tax. Verify current assessment-year circulars directly on bbmptax.karnataka.gov.in.',
   '2026-04-05', '2026-04-01', 'https://bbmptax.karnataka.gov.in', 'OFFICIAL_VERIFIED'),
  ('NTC-2026-003', NULL, 'Payment Due',
   'Sample Municipal Payment Schedule & Overdue Late Interest Alert (Demo Data)',
   'DEMO/REV/2026/14',
   'Revenue & Property Tax Wing (Demo ULB)',
   'Standard prototype assessment due date is June 30, 2026 for demonstration records. Taxpayers can use Quick Property Lookup or Citizen Login to verify dues and download SHA-256 stamped receipts.',
   '2026-05-15', '2026-06-30', NULL, 'DEMO_ANNOUNCEMENT'),
  ('NTC-2026-004', NULL, 'Maintenance',
   'XAMPP & Local Sandbox Gateway Verification Schedule',
   'DEMO/IT/2026/07',
   'Portal Infrastructure Team (Prototype)',
   'Online sandbox verification uses demo OTP 1234 and does not process live bank/UPI settlements. Staff counter receipts are verified via Cashier Reconciliation.',
   '2026-06-01', '2026-06-01', NULL, 'DEMO_ANNOUNCEMENT')
ON DUPLICATE KEY UPDATE title = VALUES(title);

INSERT INTO helpdesk_tickets (
  ticket_no, requester_name, requester_email, requester_phone, category, subject, description, status, staff_response
) VALUES (
  'TKT-2026-1001', 'Kiran Sharma (Demo)', 'kiran.demo@example.com', '9800112233',
  'Assessment Inquiry', 'How to check which methodology applies to my municipality?',
  'Looking for guidance on switching between UAV and Capital Value calculation rules.',
  'Resolved',
  'Select your State and Municipality in the top header and open the Tax Calculator or Property Tax tab to inspect the active methodology and version.'
) ON DUPLICATE KEY UPDATE subject = VALUES(subject);

INSERT INTO system_masters (master_type, master_code, master_label, config_json) VALUES
  ('assessment_year', 'AY-2026-27', '2026-27', '{"isDefault":true}'),
  ('assessment_year', 'AY-2025-26', '2025-26', '{"isDefault":false}'),
  ('property_category', 'Residential', 'Residential', '{"defaultTaxPct":20}'),
  ('property_category', 'Commercial', 'Commercial', '{"defaultTaxPct":25}'),
  ('property_category', 'Mixed Use', 'Mixed Use', '{"defaultTaxPct":22.5}'),
  ('property_category', 'Industrial', 'Industrial', '{"defaultTaxPct":25}'),
  ('exemption_category', 'None', 'None', '{"discountPct":0}'),
  ('exemption_category', 'Senior Citizen (5%)', 'Senior Citizen (5%)', '{"discountPct":5}'),
  ('exemption_category', 'Differently Abled (10%)', 'Differently Abled (10%)', '{"discountPct":10}'),
  ('exemption_category', 'Rainwater Harvesting (5%)', 'Rainwater Harvesting (5%)', '{"discountPct":5}')
ON DUPLICATE KEY UPDATE master_label = VALUES(master_label);
